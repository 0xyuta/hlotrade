import { blockhashToHex, MINUTE, popsAt, type Hash32, type Seed } from "@hlo/calc";

export interface BlockMeta {
  slot: bigint;
  blockTime: number | null;
  blockhash: string;
}

export interface SeedRpc {
  getSlot(): Promise<bigint>;
  getBlockMeta(slot: bigint): Promise<BlockMeta | null>;
  getBlocksWithLimit(startSlot: bigint, limit: number): Promise<bigint[]>;
}

/**
 * Adapts a `@solana/kit` RPC client to `SeedRpc` using `transactionDetails: "none"` and
 * `rewards: false` to minimize RPC credit usage (Guardrail #3).
 */
async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
  let delay = 1_500;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await fn();
    } catch (e: unknown) {
      const ctx = (e as { context?: { statusCode?: number; headers?: Headers } })?.context;
      const is429 = ctx?.statusCode === 429 || String(e).includes("429") || String(e).includes("Too Many Requests");
      if (attempt < 5 && is429) {
        const retryAfter = Number(ctx?.headers?.get?.("retry-after") ?? "");
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? (retryAfter + 1) * 1_000 : delay;
        await new Promise((r) => setTimeout(r, waitMs));
        delay = Math.min(delay * 2, 12_000);
        continue;
      }
      throw e;
    }
  }
  return fn();
}

export function makeSolanaSeedRpc(rpc: {
  getSlot(opts?: { commitment?: "confirmed" | "finalized" }): { send(): Promise<bigint> };
  getBlock(
    slot: bigint,
    opts: {
      transactionDetails: "none";
      rewards: false;
      maxSupportedTransactionVersion: 0;
      commitment: "confirmed";
    },
  ): { send(): Promise<{ blockTime: bigint | number | null; blockhash: string } | null> };
  getBlocksWithLimit(
    startSlot: bigint,
    limit: number,
    opts?: { commitment?: "confirmed" },
  ): { send(): Promise<readonly bigint[]> };
}): SeedRpc {
  return {
    getSlot: () => rpc.getSlot({ commitment: "confirmed" }).send(),
    async getBlockMeta(slot: bigint): Promise<BlockMeta | null> {
      try {
        const b = await withRateLimitRetry(() =>
          rpc
            .getBlock(slot, {
              transactionDetails: "none",
              rewards: false,
              maxSupportedTransactionVersion: 0,
              commitment: "confirmed",
            })
            .send(),
        );
        if (!b) return null;
        return {
          slot,
          blockTime: b.blockTime === null ? null : Number(b.blockTime),
          blockhash: b.blockhash,
        };
      } catch (e: unknown) {
        // Skipped slot (-32007) or unavailable slot (-32009) -> return null cleanly
        const code = (e as { context?: { __code?: number }; code?: number })?.context?.__code ?? (e as { code?: number })?.code;
        if (code === -32007 || code === -32009 || /skipped|missing/i.test(String(e))) {
          return null;
        }
        throw e;
      }
    },
    async getBlocksWithLimit(startSlot: bigint, limit: number): Promise<bigint[]> {
      const list = await withRateLimitRetry(() =>
        rpc.getBlocksWithLimit(startSlot, limit, { commitment: "confirmed" }).send(),
      );
      return [...list];
    },
  };
}

/** Finds the first produced block at or after `slot`, skipping empty/skipped slots cleanly. */
async function nextProducedBlock(rpc: SeedRpc, startSlot: bigint, maxSlot: bigint): Promise<BlockMeta | null> {
  if (startSlot > maxSlot) return null;
  const direct = await rpc.getBlockMeta(startSlot);
  if (direct && direct.blockTime !== null) return direct;

  const produced = await rpc.getBlocksWithLimit(startSlot, 10);
  for (const s of produced) {
    if (s > maxSlot) return null;
    const b = await rpc.getBlockMeta(s);
    if (b && b.blockTime !== null) return b;
  }
  return null;
}

/**
 * Finds the first produced Solana block at or after `targetTime` via binary search in `[lo, hi]`,
 * cleanly handling skipped slots without wasting RPC credits.
 */
async function firstBlockAtOrAfter(
  rpc: SeedRpc,
  loSlot: bigint,
  hiSlot: bigint,
  targetTime: number,
  cache: Map<bigint, BlockMeta>,
): Promise<BlockMeta> {
  const getAtOrAfter = async (s: bigint): Promise<BlockMeta | null> => {
    const cached = cache.get(s);
    if (cached) return cached;
    const b = await nextProducedBlock(rpc, s, hiSlot);
    if (b) {
      cache.set(b.slot, b);
      cache.set(s, b);
    }
    return b;
  };

  let lo = loSlot;
  let hi = hiSlot;
  let best: BlockMeta | null = null;

  const hiBlock = await getAtOrAfter(hi);
  if (!hiBlock || (hiBlock.blockTime ?? 0) < targetTime) {
    throw new Error(`refSlot ${hiSlot} blockTime ${hiBlock?.blockTime ?? "null"} is before target ${targetTime}`);
  }
  best = hiBlock;

  const loBlock = await getAtOrAfter(lo);
  if (loBlock && (loBlock.blockTime ?? 0) >= targetTime) {
    return loBlock;
  }

  // Narrow search window using Solana's ~0.4s slot cadence when catching up across many minutes
  if (loBlock && loBlock.blockTime !== null && hi - lo > 300n) {
    const dt = targetTime - loBlock.blockTime;
    if (dt > 0) {
      const est = loBlock.slot + BigInt(Math.ceil(dt * 2.8)) + 30n;
      if (est < hi) {
        const estBlock = await getAtOrAfter(est);
        if (estBlock && (estBlock.blockTime ?? 0) >= targetTime) {
          best = estBlock;
          hi = estBlock.slot - 1n;
        } else if (estBlock) {
          lo = estBlock.slot + 1n;
        }
      }
    }
  }

  while (lo <= hi) {
    const mid = (lo + hi) >> 1n;
    const midBlock = await getAtOrAfter(mid);
    if (!midBlock) {
      hi = mid - 1n;
      continue;
    }
    if ((midBlock.blockTime ?? 0) >= targetTime) {
      best = midBlock;
      if (mid === 0n) break;
      hi = mid - 1n;
    } else {
      lo = midBlock.slot + 1n;
    }
  }

  if (!best) throw new Error(`no Solana seed block found for target ${targetTime} in [${loSlot}, ${hiSlot}]`);
  return best;
}

/** Finds a deterministic non-popping placeholder hash for empty pre-activity catch-up minutes (0 points). */
function quietNonPoppingHash(minute: number, odds: number): Hash32 {
  for (let i = 1; i <= 255; i++) {
    const h = `0x${i.toString(16).padStart(64, "0")}` as Hash32;
    if (odds <= 1 || !popsAt(h, minute, odds)) return h;
  }
  return `0x${"0".repeat(63)}1` as Hash32;
}

/**
 * Resolves deterministic minute seed blockhashes for minutes `[fromMinute..throughMinute]`.
 * Each minute's seed is the first produced Solana block with `blockTime >= launchTime + (m + 1) * 60`.
 * When `skipQuietBeforeMinute` is set (zero points held before the first trade), skips redundant
 * `getBlock` RPC calls for empty pre-activity catch-up minutes to avoid public RPC rate limits.
 */
export async function fetchMinuteSeeds(
  rpc: SeedRpc,
  args: {
    launchTime: number;
    fromMinute: number;
    throughMinute: number;
    startSlot: bigint;
    refSlot: bigint;
    skipQuietBeforeMinute?: number;
    odds?: number;
  },
): Promise<Seed[]> {
  const cache = new Map<bigint, BlockMeta>();
  const seeds: Seed[] = [];
  const activeStart =
    args.skipQuietBeforeMinute !== undefined && args.skipQuietBeforeMinute > args.fromMinute
      ? Math.min(args.skipQuietBeforeMinute, args.throughMinute)
      : args.fromMinute;

  let cursorSlot = args.startSlot;
  if (activeStart > args.fromMinute) {
    // Anchor empty pre-activity minutes just before the first active minute's real block
    const firstActiveBlock = await firstBlockAtOrAfter(
      rpc,
      args.startSlot,
      args.refSlot,
      args.launchTime + (activeStart + 1) * MINUTE,
      cache,
    );
    const anchorSlot = firstActiveBlock.slot > 0n ? firstActiveBlock.slot - 1n : 0n;
    for (let m = args.fromMinute; m < activeStart; m++) {
      seeds.push({
        minute: m,
        block: anchorSlot,
        hash: quietNonPoppingHash(m, args.odds ?? 60),
      });
    }
    seeds.push({
      minute: activeStart,
      block: firstActiveBlock.slot,
      hash: blockhashToHex(firstActiveBlock.blockhash),
    });
    cursorSlot = firstActiveBlock.slot;
    for (let m = activeStart + 1; m <= args.throughMinute; m++) {
      const targetTime = args.launchTime + (m + 1) * MINUTE;
      const block = await firstBlockAtOrAfter(rpc, cursorSlot, args.refSlot, targetTime, cache);
      seeds.push({
        minute: m,
        block: block.slot,
        hash: blockhashToHex(block.blockhash),
      });
      cursorSlot = block.slot;
    }
    return seeds;
  }

  for (let m = args.fromMinute; m <= args.throughMinute; m++) {
    const targetTime = args.launchTime + (m + 1) * MINUTE;
    const block = await firstBlockAtOrAfter(rpc, cursorSlot, args.refSlot, targetTime, cache);
    seeds.push({
      minute: m,
      block: block.slot,
      hash: blockhashToHex(block.blockhash),
    });
    cursorSlot = block.slot;
  }

  return seeds;
}
