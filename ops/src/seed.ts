import { blockhashToHex, MINUTE, popsAt, type EpochSeed, type Hash32, type Seed } from "@hlo/calc";

export interface BlockMeta {
  slot: bigint;
  blockTime: number | null;
  blockhash: string;
}

export interface SeedRpc {
  getSlot(): Promise<bigint>;
  getBlockMeta(slot: bigint): Promise<BlockMeta | null>;
  getBlocksWithLimit(startSlot: bigint, limit: number): Promise<bigint[]>;
  /** Optional lightweight timestamp lookup used during binary search to conserve `getBlock` quota. */
  getBlockTime?(slot: bigint): Promise<number | null>;
}

/** Retries transient public-RPC HTTP 429 rate-limit responses with exponential backoff. */
export async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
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

/**
 * Adapts a `@solana/kit` RPC client to `SeedRpc` using `transactionDetails: "none"` and
 * `rewards: false` to minimize RPC credit usage.
 */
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
  getBlockTime?(slot: bigint): { send(): Promise<bigint | number | null> };
}): SeedRpc {
  return {
    getSlot: () => withRateLimitRetry(() => rpc.getSlot({ commitment: "confirmed" }).send()),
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
        const code =
          (e as { context?: { __code?: number }; code?: number })?.context?.__code ?? (e as { code?: number })?.code;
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
    ...(rpc.getBlockTime
      ? {
          async getBlockTime(slot: bigint): Promise<number | null> {
            try {
              const t = await withRateLimitRetry(() => rpc.getBlockTime!(slot).send());
              return t === null ? null : Number(t);
            } catch (e: unknown) {
              const code =
                (e as { context?: { __code?: number }; code?: number })?.context?.__code ??
                (e as { code?: number })?.code;
              if (code === -32007 || code === -32009 || /skipped|missing|not available/i.test(String(e))) {
                return null;
              }
              throw e;
            }
          },
        }
      : {}),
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

async function nextProducedTime(
  rpc: SeedRpc,
  startSlot: bigint,
  maxSlot: bigint,
  timeCache: Map<bigint, { slot: bigint; blockTime: number }>,
): Promise<{ slot: bigint; blockTime: number } | null> {
  if (startSlot > maxSlot) return null;
  const cached = timeCache.get(startSlot);
  if (cached) return cached;
  if (!rpc.getBlockTime) {
    const b = await nextProducedBlock(rpc, startSlot, maxSlot);
    if (!b || b.blockTime === null) return null;
    const hit = { slot: b.slot, blockTime: b.blockTime };
    timeCache.set(startSlot, hit);
    timeCache.set(b.slot, hit);
    return hit;
  }
  const direct = await rpc.getBlockTime(startSlot);
  if (direct !== null) {
    const hit = { slot: startSlot, blockTime: direct };
    timeCache.set(startSlot, hit);
    return hit;
  }
  const produced = await rpc.getBlocksWithLimit(startSlot, 10);
  for (const s of produced) {
    if (s > maxSlot) return null;
    const t = await rpc.getBlockTime(s);
    if (t !== null) {
      const hit = { slot: s, blockTime: t };
      timeCache.set(startSlot, hit);
      timeCache.set(s, hit);
      return hit;
    }
  }
  return null;
}

/**
 * Finds the first produced Solana block at or after `targetTime` via binary search in `[lo, hi]`,
 * using lightweight `getBlockTime` probes when available and calling `getBlock` ONLY ONCE on the
 * winning slot (`transactionDetails: "none"`, `rewards: false`).
 */
async function firstBlockAtOrAfter(
  rpc: SeedRpc,
  loSlot: bigint,
  hiSlot: bigint,
  targetTime: number,
  cache: Map<bigint, BlockMeta>,
  timeCache: Map<bigint, { slot: bigint; blockTime: number }>,
): Promise<BlockMeta> {
  const resolveFinalBlock = async (slot: bigint): Promise<BlockMeta> => {
    const cached = cache.get(slot);
    if (cached) return cached;
    const b = await nextProducedBlock(rpc, slot, hiSlot);
    if (!b) throw new Error(`no Solana seed block found at ${slot}`);
    cache.set(slot, b);
    cache.set(b.slot, b);
    return b;
  };

  let lo = loSlot;
  let hi = hiSlot;
  let bestSlot: bigint | null = null;

  const hiHit = await nextProducedTime(rpc, hi, hiSlot, timeCache);
  if (!hiHit || hiHit.blockTime < targetTime) {
    throw new Error(`refSlot ${hiSlot} blockTime ${hiHit?.blockTime ?? "null"} is before target ${targetTime}`);
  }
  bestSlot = hiHit.slot;

  const loHit = await nextProducedTime(rpc, lo, hiSlot, timeCache);
  if (loHit && loHit.blockTime >= targetTime) {
    return resolveFinalBlock(loHit.slot);
  }

  if (loHit && hi - lo > 300n) {
    const dt = targetTime - loHit.blockTime;
    if (dt > 0) {
      const est = loHit.slot + BigInt(Math.ceil(dt * 2.8)) + 30n;
      if (est < hi) {
        const estHit = await nextProducedTime(rpc, est, hiSlot, timeCache);
        if (estHit && estHit.blockTime >= targetTime) {
          bestSlot = estHit.slot;
          hi = estHit.slot - 1n;
        } else if (estHit) {
          lo = estHit.slot + 1n;
        }
      }
    }
  }

  while (lo <= hi) {
    const mid = (lo + hi) >> 1n;
    const midHit = await nextProducedTime(rpc, mid, hiSlot, timeCache);
    if (!midHit) {
      hi = mid - 1n;
      continue;
    }
    if (midHit.blockTime >= targetTime) {
      bestSlot = midHit.slot;
      if (mid === 0n) break;
      hi = mid - 1n;
    } else {
      lo = midHit.slot + 1n;
    }
  }

  if (bestSlot === null) {
    throw new Error(`no Solana seed block found for target ${targetTime} in [${loSlot}, ${hiSlot}]`);
  }
  return resolveFinalBlock(bestSlot);
}

/**
 * Resolves the deterministic Solana seed blockhash for a SINGLE active epoch (`fees > 0`):
 * the first produced block at or after `epochLaunchTime + (epoch + 1) * epochSeconds`.
 * Never called on quiet 0-fee epochs!
 */
export async function fetchActiveEpochSeed(
  rpc: SeedRpc,
  args: {
    epochLaunchTime: number;
    epochSeconds: number;
    epoch: number;
    startSlot: bigint;
    refSlot: bigint;
  },
): Promise<EpochSeed> {
  const targetTime = args.epochLaunchTime + (args.epoch + 1) * args.epochSeconds;
  const cache = new Map<bigint, BlockMeta>();
  const timeCache = new Map<bigint, { slot: bigint; blockTime: number }>();
  const block = await firstBlockAtOrAfter(rpc, args.startSlot, args.refSlot, targetTime, cache, timeCache);
  return {
    epoch: args.epoch,
    slot: block.slot,
    hash: blockhashToHex(block.blockhash),
  };
}

function quietNonPoppingHash(minute: number, odds: number): Hash32 {
  for (let i = 1; i <= 255; i++) {
    const h = `0x${i.toString(16).padStart(64, "0")}` as Hash32;
    if (odds <= 1 || !popsAt(h, minute, odds)) return h;
  }
  return `0x${"0".repeat(63)}1` as Hash32;
}

/** @deprecated Legacy minute-seed helper retained for existing unit tests. */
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
  const timeCache = new Map<bigint, { slot: bigint; blockTime: number }>();
  const seeds: Seed[] = [];
  const activeStart =
    args.skipQuietBeforeMinute !== undefined && args.skipQuietBeforeMinute > args.fromMinute
      ? Math.min(args.skipQuietBeforeMinute, args.throughMinute)
      : args.fromMinute;

  let cursorSlot = args.startSlot;
  if (activeStart > args.fromMinute) {
    const firstActiveBlock = await firstBlockAtOrAfter(
      rpc,
      args.startSlot,
      args.refSlot,
      args.launchTime + (activeStart + 1) * MINUTE,
      cache,
      timeCache,
    );
    const anchorSlot = firstActiveBlock.slot > 0n ? firstActiveBlock.slot - 1n : 0n;
    for (let m = args.fromMinute; m < activeStart; m++) {
      seeds.push({ minute: m, block: anchorSlot, hash: quietNonPoppingHash(m, args.odds ?? 60) });
    }
    seeds.push({ minute: activeStart, block: firstActiveBlock.slot, hash: blockhashToHex(firstActiveBlock.blockhash) });
    cursorSlot = firstActiveBlock.slot;
    for (let m = activeStart + 1; m <= args.throughMinute; m++) {
      const targetTime = args.launchTime + (m + 1) * MINUTE;
      const block = await firstBlockAtOrAfter(rpc, cursorSlot, args.refSlot, targetTime, cache, timeCache);
      seeds.push({ minute: m, block: block.slot, hash: blockhashToHex(block.blockhash) });
      cursorSlot = block.slot;
    }
    return seeds;
  }

  for (let m = args.fromMinute; m <= args.throughMinute; m++) {
    const targetTime = args.launchTime + (m + 1) * MINUTE;
    const block = await firstBlockAtOrAfter(rpc, cursorSlot, args.refSlot, targetTime, cache, timeCache);
    seeds.push({ minute: m, block: block.slot, hash: blockhashToHex(block.blockhash) });
    cursorSlot = block.slot;
  }
  return seeds;
}
