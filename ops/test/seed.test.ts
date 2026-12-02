import { encodePubkey } from "@hlo/calc";
import { describe, expect, it, vi } from "vitest";
import { fetchMinuteSeeds, makeSolanaSeedRpc, type BlockMeta, type SeedRpc } from "../src/seed.js";

function fakeHash(n: number): string {
  const b = new Uint8Array(32);
  b[31] = n & 0xff;
  b[30] = (n >>> 8) & 0xff;
  return encodePubkey(b);
}

describe("Solana minute seed blockhash fetcher (Guardrail #3)", () => {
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

  it("binary searches the first non-skipped block at or after minute end", async () => {
    const launchTime = 1_700_000_000;
    // Slots 100..200 advance 2s/slot; slots 129, 130, 131 are skipped -> minute 0 end (1_700_000_060) lands at slot 132!
    const skipped = new Set<bigint>([129n, 130n, 131n]);
    const rpc: SeedRpc = {
      async getSlot() {
        return 200n;
      },
      async getBlockMeta(slot: bigint): Promise<BlockMeta | null> {
        if (skipped.has(slot)) return null;
        return {
          slot,
          blockTime: launchTime + Number(slot - 100n) * 2,
          blockhash: fakeHash(Number(slot)),
        };
      },
      async getBlocksWithLimit(start: bigint, limit: number): Promise<bigint[]> {
        const out: bigint[] = [];
        for (let s = start; out.length < limit && s <= 200n; s++) {
          if (!skipped.has(s)) out.push(s);
        }
        return out;
      },
    };

    const seeds = await fetchMinuteSeeds(rpc, {
      launchTime,
      fromMinute: 0,
      throughMinute: 1,
      startSlot: 100n,
      refSlot: 200n,
    });
    expect(seeds).toHaveLength(2);
    expect(seeds[0].block).toBe(132n); // skipped 130 & 131, cleanly picked 132
    expect(seeds[1].block).toBe(160n); // launchTime + 120s = slot 160
  });
});
