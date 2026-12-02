import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFlightFillsFromTx, splitFlightLogBlocks, type RawFlightTx } from "../src/flight-parser.js";

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/flight-mainnet-txs.json", import.meta.url), "utf8"),
) as {
  batched: RawFlightTx;
  singleFill: RawFlightTx;
  nonFill: RawFlightTx;
};

describe("Flight mainnet transaction parser", () => {
  it("scopes per-invoke logs on a real batched Market + Conditional tx with ZERO double-counting", () => {
    const blocks = splitFlightLogBlocks(fixtures.batched.logMessages);
    expect(blocks.length).toBeGreaterThanOrEqual(2);

    const fills = parseFlightFillsFromTx(fixtures.batched);
    // Only the Place Market Order instruction filled; the batched Place Position Conditional Order must NOT double-count it
    expect(fills).toHaveLength(1);
    expect(fills[0].signature).toBe(fixtures.batched.signature);
    expect(fills[0].key).toBe(`${fixtures.batched.signature}:${fills[0].ixIndex}`);
    expect(fills[0].tradeAmountMicroUsdc).toBeGreaterThan(0n);
    expect(fills[0].collectedFeeMicroUsdc).toBeGreaterThan(0n);
    // Verified mainnet builder fee is 5 bps
    const bps = Number(fills[0].collectedFeeMicroUsdc * 10_000n) / Number(fills[0].tradeAmountMicroUsdc);
    expect(bps).toBeGreaterThan(4.9);
    expect(bps).toBeLessThan(5.1);
    expect(fills[0].candidateTraderPdas.length).toBeGreaterThan(0);
  });

  it("parses a real single direct Flight fill accurately", () => {
    const fills = parseFlightFillsFromTx(fixtures.singleFill);
    expect(fills).toHaveLength(1);
    expect(fills[0].collectedFeeMicroUsdc).toBeGreaterThan(0n);
    expect(fills[0].builderAuthority.length).toBeGreaterThanOrEqual(32);
    expect(fills[0].builderTraderAccount.length).toBeGreaterThanOrEqual(32);
  });

  it("ignores real non-fill conditional order transactions", () => {
    const fills = parseFlightFillsFromTx(fixtures.nonFill);
    expect(fills).toHaveLength(0);
  });

  it("filters strictly by builderAuthority and ignores failed transactions", () => {
    const fills = parseFlightFillsFromTx(fixtures.batched);
    const realBuilder = fills[0].builderAuthority;
    expect(parseFlightFillsFromTx(fixtures.batched, { builderAuthority: realBuilder })).toHaveLength(1);
    expect(
      parseFlightFillsFromTx(fixtures.batched, { builderAuthority: "11111111111111111111111111111111" }),
    ).toHaveLength(0);
    expect(parseFlightFillsFromTx({ ...fixtures.batched, err: { InstructionError: [0, "Custom"] } })).toHaveLength(0);
  });
});
