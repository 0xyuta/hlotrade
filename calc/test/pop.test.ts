import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bytesToHex32, popMinimum, popOdds, popsAt, WEIGHT_SCALE } from "../src/index.js";

describe("Solana epoch pop rules", () => {
  it("odds: 60 on mainnet-beta and devnet, 1 on localnet", () => {
    expect(popOdds("mainnet-beta")).toBe(60);
    expect(popOdds("devnet")).toBe(60);
    expect(popOdds("localnet")).toBe(1);
  });

  it("minimums are scaled by WEIGHT_SCALE on mainnet-beta and 0 on devnet/localnet", () => {
    expect(popMinimum("mainnet-beta")).toEqual({ fromEpoch: 0, units: 100_000n * WEIGHT_SCALE });
    expect(popMinimum("devnet")).toEqual({ fromEpoch: 0, units: 0n });
    expect(popMinimum("localnet")).toEqual({ fromEpoch: 0, units: 0n });
  });
});

describe("popsAt (SHA-256)", () => {
  const h1 = bytesToHex32(new Uint8Array(32).fill(1));

  it("odds 1 always pops; epoch is mixed into the hash so same blockhash draws independently", () => {
    expect(popsAt(h1, 5, 1)).toBe(true);
    const draws = Array.from({ length: 200 }, (_, e) => popsAt(h1, e, 2));
    expect(draws.some(Boolean)).toBe(true);
    expect(draws.some((x) => !x)).toBe(true);
  });

  it("is deterministic for any 32-byte hash, epoch and odds", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 1, max: 2000 }),
        (bytes, e, odds) => {
          const h = bytesToHex32(bytes);
          expect(popsAt(h, e, odds)).toBe(popsAt(h, e, odds));
        },
      ),
    );
  });
});
