import { encodePubkey } from "@hlo/calc";
import { describe, expect, it, vi } from "vitest";
import { fetchActiveEpochSeed, makeSolanaSeedRpc, type BlockMeta, type SeedRpc } from "../src/seed.js";

function fakeHash(n: number): string {
  const b = new Uint8Array(32);
  b[31] = n & 0xff;
  b[30] = (n >>> 8) & 0xff;
  return encodePubkey(b);
}

describe("Solana active-epoch seed blockhash fetcher", () => {
  it("always requests transactionDetails='none' and rewards=false and handles skipped slots cleanly", async () => {
    const getBlock = vi.fn((slot: bigint, opts: unknown) => ({
      async send() {
        expect(opts).toEqual({
          transactionDetails: "none",
          rewards: false,
          maxSupportedTransactionVersion: 0,
          commitment: "confirmed",
        });
        if (slot === 101n) {
          const err = new Error("Slot 101 was skipped");
          (err as { code?: number }).code = -32007;
          throw err;
        }
        return { blockTime: 1_700_000_000 + Number(slot - 100n) * 10, blockhash: fakeHash(Number(slot)) };
      },
    }));

    const rpc = makeSolanaSeedRpc({
      getSlot: () => ({ send: async () => 120n }),
      getBlock: getBlock as never,
      getBlocksWithLimit: (start: bigint) => ({
        send: async () => [start + 1n, start + 2n],
      }),
    });

    expect(await rpc.getBlockMeta(101n)).toBeNull();
    const ok = await rpc.getBlockMeta(102n);
    expect(ok?.blockTime).toBe(1_700_000_020);
    expect(getBlock).toHaveBeenCalledTimes(2);
  });

  it("binary searches the first non-skipped block at or after epoch end using getBlockTime and calls getBlock ONLY ONCE", async () => {
    const epochLaunchTime = 1_700_000_000;
    const epochSeconds = 300;
    // Slots 100..400 advance 2s/slot; epoch 0 ends at launch + 300 = slot 250; slots 249, 250, 251 skipped -> slot 252!
    const skipped = new Set<bigint>([249n, 250n, 251n]);
    let getBlockCalls = 0;

    const rpc: SeedRpc = {
      async getSlot() {
        return 400n;
      },
      async getBlockTime(slot: bigint): Promise<number | null> {
        if (skipped.has(slot)) return null;
        return epochLaunchTime + Number(slot - 100n) * 2;
      },
      async getBlockMeta(slot: bigint): Promise<BlockMeta | null> {
        getBlockCalls++;
        if (skipped.has(slot)) return null;
        return {
          slot,
          blockTime: epochLaunchTime + Number(slot - 100n) * 2,
          blockhash: fakeHash(Number(slot)),
        };
      },
      async getBlocksWithLimit(start: bigint, limit: number): Promise<bigint[]> {
        const out: bigint[] = [];
        for (let s = start; out.length < limit && s <= 400n; s++) {
          if (!skipped.has(s)) out.push(s);
        }
        return out;
      },
    };

    const seed = await fetchActiveEpochSeed(rpc, {
      epochLaunchTime,
      epochSeconds,
      epoch: 0,
      startSlot: 100n,
      refSlot: 400n,
    });
    expect(seed.epoch).toBe(0);
    expect(seed.slot).toBe(252n); // skipped 250 & 251, cleanly picked 252
    expect(getBlockCalls).toBe(1); // ONLY 1 getBlock call on the winning slot!
  });
});
