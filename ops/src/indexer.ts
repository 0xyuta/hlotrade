import { decodeTrader, PHOENIX_PROGRAM_ADDRESS } from "@ellipsis-labs/rise";
import { minuteOf, type Addr, type FeeRow } from "@hlo/calc";
import { address, type Address } from "@solana/kit";
import {
  parseDevnetFillsFromTx,
  parseFlightFillsFromTx,
  type ParsedFlightFill,
  type RawFlightTx,
  type RawInstructionLike,
} from "./flight-parser.js";
import type { Store } from "./store.js";

export interface IndexerState {
  v: 1;
  /** Most recent confirmed signature fully processed on builderTraderAccount. */
  lastSignature: string | null;
  /** Bounded ring of dedupe keys `${signature}:${ixIndex}` persisted across restarts. */
  seenKeys: string[];
  /** minute -> user (owner authority) -> accumulated micro-USDC fees (decimal string). */
  fillsByMinute: Record<string, Record<string, string>>;
  /** Cached Phoenix Trader PDA -> owner authority pubkey (eliminates redundant RPC calls). */
  traderOwners: Record<string, string>;
}

const MAX_SEEN_KEYS = 50_000;

export interface IndexerRpc {
  getSignaturesForAddress(
    target: Address,
    opts: { until?: string; before?: string; limit: number },
  ): Promise<readonly { signature: string; err: unknown }[]>;
  getTransaction(signature: string): Promise<RawFlightTx | null>;
  resolveTraderOwner(traderPda: Addr): Promise<Addr | null>;
}

/** Adapts a `@solana/kit` RPC client to `IndexerRpc`. */
export function makeSolanaIndexerRpc(rpc: {
  getSignaturesForAddress(
    target: Address,
    opts?: { until?: unknown; before?: unknown; limit?: number; commitment?: "confirmed" },
  ): { send(): Promise<readonly { signature: string; err: unknown }[]> };
  getTransaction(
    sig: unknown,
    opts: { encoding: "jsonParsed"; maxSupportedTransactionVersion: 0; commitment: "confirmed" },
  ): { send(): Promise<unknown> };
  getAccountInfo(
    addr: Address,
    opts: { encoding: "base64"; commitment: "confirmed" },
  ): { send(): Promise<{ value: { owner: string; data: readonly [string, string] } | null }> };
}): IndexerRpc {
  return {
    async getSignaturesForAddress(target, opts) {
      return rpc
        .getSignaturesForAddress(target, {
          ...(opts.until ? { until: opts.until } : {}),
          ...(opts.before ? { before: opts.before } : {}),
          limit: opts.limit,
          commitment: "confirmed",
        })
        .send();
    },
    async getTransaction(signature) {
      const tx = (await rpc
        .getTransaction(signature, {
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
          commitment: "confirmed",
        })
        .send()) as {
        slot: bigint | number;
        blockTime: bigint | number | null;
        meta: {
          err: unknown;
          logMessages?: readonly string[];
          innerInstructions?: readonly {
            index: number;
            instructions: readonly { programId?: string; accounts?: readonly string[] }[];
          }[];
        } | null;
        transaction: {
          message: {
            instructions: readonly RawInstructionLike[];
          };
        };
      } | null;
      if (!tx || !tx.meta) return null;
      return {
        signature,
        slot: Number(tx.slot),
        blockTime: tx.blockTime === null ? null : Number(tx.blockTime),
        err: tx.meta.err,
        logMessages: tx.meta.logMessages ?? [],
        instructions: tx.transaction.message.instructions,
        innerInstructions: tx.meta.innerInstructions ?? [],
      };
    },
    async resolveTraderOwner(traderPda: Addr): Promise<Addr | null> {
      try {
        const info = await rpc
          .getAccountInfo(address(traderPda), { encoding: "base64", commitment: "confirmed" })
          .send();
        if (!info.value || info.value.owner !== PHOENIX_PROGRAM_ADDRESS) return null;
        const decoded = decodeTrader(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
        return decoded?.authority ? (String(decoded.authority) as Addr) : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Idempotent Flight fill indexer (Guardrail #1):
 * - Persists `(signature, ixIndex)` dedupe keys, cursor, and `fillsByMinute` in `STATE_DIR`.
 * - Safe across restarts and concurrent Helius WS `logsSubscribe` + 15s poller overlaps.
 * - Never mutates minutes `< sealedNextMinute` (already published checkpoints stay immutable).
 */
export class FlightIndexer {
  private state: IndexerState;
  private seen: Set<string>;

  constructor(
    private readonly store: Store,
    private readonly rpc: IndexerRpc,
    private readonly opts: {
      launchTime: number;
      builderAuthority: Addr;
      builderTraderAccount: Address;
      mode?: "flight" | "devnet";
      usdcMint?: Address;
    },
  ) {
    this.state = store.readJson<IndexerState>("indexer-state", {
      v: 1,
      lastSignature: null,
      seenKeys: [],
      fillsByMinute: {},
      traderOwners: {},
    });
    this.seen = new Set(this.state.seenKeys);
  }

  private save() {
    if (this.state.seenKeys.length > MAX_SEEN_KEYS) {
      this.state.seenKeys = this.state.seenKeys.slice(-MAX_SEEN_KEYS);
      this.seen = new Set(this.state.seenKeys);
    }
    this.store.writeJson("indexer-state", this.state);
  }

  private async resolveOwner(fill: ParsedFlightFill): Promise<Addr> {
    for (const pda of fill.candidateTraderPdas) {
      const cached = this.state.traderOwners[pda];
      if (cached) return cached as Addr;
      const owner = await this.rpc.resolveTraderOwner(pda);
      if (owner) {
        this.state.traderOwners[pda] = owner;
        return owner;
      }
    }
    // Fallback to transaction signer if trader account could not be decoded
    return fill.signerWallet;
  }

  /**
   * Ingests a single confirmed transaction idempotently.
   * Returns count of newly recorded fills (0 if duplicate, non-fill, or before `sealedNextMinute`).
   */
  async ingestTransaction(tx: RawFlightTx, sealedNextMinute: number): Promise<number> {
    const fills =
      this.opts.mode === "devnet" && this.opts.usdcMint
        ? parseDevnetFillsFromTx(tx, {
            builderAuthority: this.opts.builderAuthority,
            builderUsdcAta: this.opts.builderTraderAccount,
            usdcMint: this.opts.usdcMint,
          })
        : parseFlightFillsFromTx(tx, {
            builderAuthority: this.opts.builderAuthority,
            builderTraderAccount: this.opts.builderTraderAccount,
          });
    let added = 0;

    for (const fill of fills) {
      if (this.seen.has(fill.key)) continue;
      const m = minuteOf(this.opts.launchTime, fill.blockTime);
      if (m < 0 || m < sealedNextMinute) {
        // Already-published checkpoint minute or pre-launch fill: record key, never mutate history!
        this.seen.add(fill.key);
        this.state.seenKeys.push(fill.key);
        continue;
      }
      const owner = await this.resolveOwner(fill);
      const mKey = String(m);
      const bucket = (this.state.fillsByMinute[mKey] ??= {});
      const prev = BigInt(bucket[owner] ?? "0");
      bucket[owner] = (prev + fill.collectedFeeMicroUsdc).toString();

      this.seen.add(fill.key);
      this.state.seenKeys.push(fill.key);
      added++;
    }

    if (added > 0) this.save();
    return added;
  }

  /**
   * Polls `getSignaturesForAddress(builderTraderAccount)` since `lastSignature` and ingests
   * any missed transactions in chronological (oldest-first) order.
   */
  async pollNewFills(sealedNextMinute: number, maxPages = 10): Promise<number> {
    const sigs: string[] = [];
    let before: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const batch = await this.rpc.getSignaturesForAddress(this.opts.builderTraderAccount, {
        until: this.state.lastSignature ?? undefined,
        before,
        limit: 100,
      });
      if (batch.length === 0) break;
      for (const s of batch) {
        if (!s.err) sigs.push(s.signature);
      }
      if (batch.length < 100) break;
      before = batch[batch.length - 1].signature;
    }

    if (sigs.length === 0) return 0;

    // Process oldest -> newest
    let totalAdded = 0;
    for (let i = sigs.length - 1; i >= 0; i--) {
      const tx = await this.rpc.getTransaction(sigs[i]);
      if (tx) totalAdded += await this.ingestTransaction(tx, sealedNextMinute);
    }

    this.state.lastSignature = sigs[0];
    this.save();
    return totalAdded;
  }

  /** Ingests a single signature delivered by Helius WebSocket `logsSubscribe`. */
  async ingestSignature(signature: string, sealedNextMinute: number): Promise<number> {
    const tx = await this.rpc.getTransaction(signature);
    if (!tx) return 0;
    return this.ingestTransaction(tx, sealedNextMinute);
  }

  /** Returns sorted canonical FeeRows for minutes `[fromMinute..throughMinute]`. */
  rowsForRange(fromMinute: number, throughMinute: number): FeeRow[] {
    const out: FeeRow[] = [];
    for (let m = fromMinute; m <= throughMinute; m++) {
      const bucket = this.state.fillsByMinute[String(m)];
      if (!bucket) continue;
      const users = Object.keys(bucket).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const u of users) {
        const fee = BigInt(bucket[u]);
        if (fee > 0n) out.push({ minute: m, user: u as Addr, fee });
      }
    }
    return out;
  }

  /** Prunes already-checkpointed minute buckets older than `keepFromMinute` to bound disk size. */
  pruneMinutesBefore(keepFromMinute: number) {
    let changed = false;
    for (const k of Object.keys(this.state.fillsByMinute)) {
      if (Number(k) < keepFromMinute) {
        delete this.state.fillsByMinute[k];
        changed = true;
      }
    }
    if (changed) this.save();
  }

  get seenCount(): number {
    return this.seen.size;
  }
}

/**
 * Lightweight Helius/Solana WebSocket `logsSubscribe` listener mentioning `builderTraderAccount`.
 * Triggers `onSignature(sig)` immediately on live confirmed Flight fills; reconnects with backoff.
 */
export function startFlightLogStream(args: {
  wsUrl: string;
  builderTraderAccount: Address;
  onSignature: (sig: string) => void;
  onError?: (err: string) => void;
}): { stop(): void } {
  let stopped = false;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (stopped) return;
    try {
      ws = new WebSocket(args.wsUrl);
      ws.addEventListener("open", () => {
        ws?.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "logsSubscribe",
            params: [
              { mentions: [args.builderTraderAccount] },
              { commitment: "confirmed" },
            ],
          }),
        );
      });
      ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            params?: { result?: { value?: { signature?: string; err?: unknown } } };
          };
          const val = msg.params?.result?.value;
          if (val?.signature && !val.err) args.onSignature(val.signature);
        } catch {
          // ignore malformed frames
        }
      });
      ws.addEventListener("close", () => {
        if (!stopped) timer = setTimeout(connect, 3_000);
      });
      ws.addEventListener("error", () => {
        args.onError?.("Flight WS connection error");
      });
    } catch (e) {
      args.onError?.(`Flight WS connect failed: ${(e as Error).message}`);
      if (!stopped) timer = setTimeout(connect, 5_000);
    }
  };

  connect();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    },
  };
}
