import { flight, PHOENIX_PROGRAM_ADDRESS } from "@ellipsis-labs/rise";
import type { Addr } from "@hlo/calc";

export const FLIGHT_PROGRAM_ID: string = flight.FLIGHT_PROGRAM_ADDRESS;
export const PHOENIX_PROGRAM_ID: string = PHOENIX_PROGRAM_ADDRESS;
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SPL_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export interface RawInstructionLike {
  programId?: string;
  program?: string;
  accounts?: readonly string[];
  parsed?: unknown;
}

export interface RawInnerGroupLike {
  index: number;
  instructions: readonly RawInstructionLike[];
}

export interface RawFlightTx {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown;
  logMessages: readonly string[];
  instructions: readonly RawInstructionLike[];
  innerInstructions: readonly RawInnerGroupLike[];
}

export interface ParsedFlightFill {
  /** Deterministic dedupe key: `${signature}:${ixIndex}`. */
  key: string;
  signature: string;
  ixIndex: number;
  slot: number;
  blockTime: number;
  builderAuthority: Addr;
  builderTraderAccount: Addr;
  signerWallet: Addr;
  /** Candidate Phoenix trader PDA accounts from inner Phoenix instruction (for owner resolution). */
  candidateTraderPdas: Addr[];
  tradeAmountMicroUsdc: bigint;
  collectedFeeMicroUsdc: bigint;
}

const FEE_LOG_RE = /Found trade amount (\d+), collected fee: (\d+)/;

/**
 * Splits a Solana transaction's flat `logMessages` into per-instruction log slices for each
 * top-level `Program F1ight... invoke [1]` ... `success` / `failed` block.
 * Prevents double-counting when a transaction batches multiple Flight instructions
 * (e.g., PlaceMarketOrder + PlacePositionConditionalOrder in one tx).
 */
export function splitFlightLogBlocks(logs: readonly string[]): string[][] {
  const blocks: string[][] = [];
  let current: string[] | null = null;
  const startLine = `Program ${FLIGHT_PROGRAM_ID} invoke [1]`;
  const okLine = `Program ${FLIGHT_PROGRAM_ID} success`;
  const failPrefix = `Program ${FLIGHT_PROGRAM_ID} failed`;

  for (const line of logs) {
    if (line === startLine) {
      current = [line];
    } else if (current) {
      current.push(line);
      if (line === okLine || line.startsWith(failPrefix)) {
        blocks.push(current);
        current = null;
      }
    }
  }
  return blocks;
}

/**
 * Parses all direct Flight fills belonging to `expectedBuilderAuthority` (and optionally
 * `expectedBuilderTraderAccount`) out of a confirmed Solana transaction.
 * Only direct fills with `collectedFee > 0` AND a confirmed `Transfer Collateral` CPI are returned.
 */
export function parseFlightFillsFromTx(
  tx: RawFlightTx,
  filter: { builderAuthority?: string; builderTraderAccount?: string } = {},
): ParsedFlightFill[] {
  if (tx.err !== null && tx.err !== undefined) return [];
  if (tx.blockTime === null || !Number.isSafeInteger(tx.blockTime)) return [];

  const flightBlocks = splitFlightLogBlocks(tx.logMessages);
  const out: ParsedFlightFill[] = [];
  let flightBlockCursor = 0;

  for (let ixIndex = 0; ixIndex < tx.instructions.length; ixIndex++) {
    const ix = tx.instructions[ixIndex];
    if (ix.programId !== FLIGHT_PROGRAM_ID) continue;

    const ixLogs = flightBlocks[flightBlockCursor++] ?? [];
    const accs = ix.accounts ?? [];
    if (accs.length < 6) continue;

    const builderAuthority = accs[2];
    const builderTraderAccount = accs[3];
    const signerWallet = accs[5];

    if (filter.builderAuthority && builderAuthority !== filter.builderAuthority) continue;
    if (filter.builderTraderAccount && builderTraderAccount !== filter.builderTraderAccount) continue;

    // Require BOTH the fee log AND an inner Phoenix Collateral Transfer CPI inside this Flight block.
    const hasTransferCollateral = ixLogs.some((l) => l.includes("Phoenix Eternal: Transfer Collateral"));
    if (!hasTransferCollateral) continue;

    let tradeAmount = 0n;
    let collectedFee = 0n;
    for (const line of ixLogs) {
      const m = FEE_LOG_RE.exec(line);
      if (m) {
        tradeAmount = BigInt(m[1]);
        collectedFee = BigInt(m[2]);
        break;
      }
    }
    if (collectedFee <= 0n) continue;

    const inner = tx.innerInstructions.find((g) => g.index === ixIndex)?.instructions ?? [];
    const firstPhoenixIx = inner.find((i) => i.programId === PHOENIX_PROGRAM_ID);
    const candidateTraderPdas = (firstPhoenixIx?.accounts ?? [])
      .slice(2, 8)
      .filter((a) => a && a !== builderTraderAccount && a !== PHOENIX_PROGRAM_ID) as Addr[];

    out.push({
      key: `${tx.signature}:${ixIndex}`,
      signature: tx.signature,
      ixIndex,
      slot: tx.slot,
      blockTime: tx.blockTime,
      builderAuthority: builderAuthority as Addr,
      builderTraderAccount: builderTraderAccount as Addr,
      signerWallet: signerWallet as Addr,
      candidateTraderPdas,
      tradeAmountMicroUsdc: tradeAmount,
      collectedFeeMicroUsdc: collectedFee,
    });
  }

  return out;
}

/**
 * Parses verified Devnet HLO fill transactions (real SPL test-USDC fee transfer to `builderUsdcAta`
 * paired with a structured `hlo_devnet_fill` SPL Memo).
 * Security: ALWAYS trusts the verified on-chain SPL transfer amount & transfer authority, never
 * an unbacked memo alone.
 */
export function parseDevnetFillsFromTx(
  tx: RawFlightTx,
  filter: { builderAuthority: string; builderUsdcAta: string; usdcMint: string },
): ParsedFlightFill[] {
  if (tx.err !== null && tx.err !== undefined) return [];
  if (tx.blockTime === null || !Number.isSafeInteger(tx.blockTime)) return [];

  let memoNotional = 0n;
  let hasFillMemo = false;
  for (const ix of tx.instructions) {
    if (ix.programId !== SPL_MEMO_PROGRAM_ID && ix.program !== "spl-memo") continue;
    if (typeof ix.parsed !== "string") continue;
    try {
      const obj = JSON.parse(ix.parsed) as { kind?: string; builder?: string; notional_1e6?: string };
      if (obj.kind === "hlo_devnet_fill" && (!obj.builder || obj.builder === filter.builderAuthority)) {
        hasFillMemo = true;
        if (obj.notional_1e6 && /^\d+$/.test(obj.notional_1e6)) {
          memoNotional = BigInt(obj.notional_1e6);
        }
      }
    } catch {
      // ignore non-JSON memos
    }
  }
  if (!hasFillMemo) return [];

  const out: ParsedFlightFill[] = [];
  for (let ixIndex = 0; ixIndex < tx.instructions.length; ixIndex++) {
    const ix = tx.instructions[ixIndex];
    if (ix.programId !== SPL_TOKEN_PROGRAM_ID && ix.program !== "spl-token") continue;
    const p = ix.parsed as {
      type?: string;
      info?: {
        destination?: string;
        authority?: string;
        mint?: string;
        amount?: string;
        tokenAmount?: { amount?: string };
      };
    } | undefined;
    if (!p || (p.type !== "transferChecked" && p.type !== "transfer")) continue;
    const info = p.info;
    if (!info || info.destination !== filter.builderUsdcAta || !info.authority) continue;
    if (info.mint && info.mint !== filter.usdcMint) continue;

    const rawAmt = info.tokenAmount?.amount ?? info.amount;
    if (!rawAmt || !/^\d+$/.test(rawAmt)) continue;
    const fee = BigInt(rawAmt);
    if (fee <= 0n) continue;

    out.push({
      key: `${tx.signature}:${ixIndex}`,
      signature: tx.signature,
      ixIndex,
      slot: tx.slot,
      blockTime: tx.blockTime,
      builderAuthority: filter.builderAuthority as Addr,
      builderTraderAccount: filter.builderUsdcAta as Addr,
      signerWallet: info.authority as Addr,
      candidateTraderPdas: [],
      tradeAmountMicroUsdc: memoNotional > 0n ? memoNotional : fee * 2_000n,
      collectedFeeMicroUsdc: fee,
    });
  }
  return out;
}
