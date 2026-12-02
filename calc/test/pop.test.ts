import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bytesToHex32, popMinimum, popOdds, popsAt, quietMinuteFrom } from "../src/index.js";

describe("Solana pop rules", () => {
  it("odds: 60 on mainnet-beta (hackathon), 60 on devnet, 1 on localnet", () => {
    expect(popOdds("mainnet-beta")).toBe(60);
    expect(popOdds("devnet")).toBe(60);
    expect(popOdds("localnet")).toBe(1);
  });

  it("minimums and quiet minutes", () => {
    expect(popMinimum("mainnet-beta")).toEqual({ fromMinute: 0, units: 100_000n });
    expect(popMinimum("devnet")).toEqual({ fromMinute: 0, units: 0n });
    expect(popMinimum("localnet")).toEqual({ fromMinute: 0, units: 0n });
    expect(quietMinuteFrom("mainnet-beta")).toBe(0);
    expect(quietMinuteFrom("localnet")).toBe(0);
  });
});

describe("popsAt (SHA-256)", () => {
  const h1 = bytesToHex32(new Uint8Array(32).fill(1));

  it("odds 1 always pops; minute is in the hash so same blockhash draws separately", () => {
    expect(popsAt(h1, 5, 1)).toBe(true);
    const draws = Array.from({ length: 200 }, (_, m) => popsAt(h1, m, 2));
    expect(draws.some(Boolean)).toBe(true);
    expect(draws.some((x) => !x)).toBe(true);
  });

  it("is deterministic for any 32-byte hash, minute and odds", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 1, max: 2000 }),
        (bytes, m, odds) => {
          const h = bytesToHex32(bytes);
          expect(popsAt(h, m, odds)).toBe(popsAt(h, m, odds));
        },
      ),
    );
  });
});
