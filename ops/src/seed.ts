import { blockhashToHex, MINUTE, type Seed } from "@hlo/calc";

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
        const b = await rpc
          .getBlock(slot, {
            transactionDetails: "none",
            rewards: false,
            maxSupportedTransactionVersion: 0,
            commitment: "confirmed",
          })
          .send();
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
      const list = await rpc.getBlocksWithLimit(startSlot, limit, { commitment: "confirmed" }).send();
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

/**
 * Resolves deterministic minute seed blockhashes for minutes `[fromMinute..throughMinute]`.
 * Each minute's seed is the first produced Solana block with `blockTime >= launchTime + (m + 1) * 60`.
 */
export async function fetchMinuteSeeds(
  rpc: SeedRpc,
  args: {
    launchTime: number;
    fromMinute: number;
    throughMinute: number;
    startSlot: bigint;
    refSlot: bigint;
  },
): Promise<Seed[]> {
  const cache = new Map<bigint, BlockMeta>();
  const seeds: Seed[] = [];
  let cursorSlot = args.startSlot;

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
