import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseDevnetFillsFromTx,
  parseFlightFillsFromTx,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  splitFlightLogBlocks,
  type RawFlightTx,
} from "../src/flight-parser.js";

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

  it("parses verified Devnet SPL fee transfers + memo and rejects spoofed memos without SPL transfer", () => {
    const builder = "J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE";
    const builderAta = "62dtwXapyw2ZJgMPFDFWAc22oWQk1RmPMVGhgMfegyUB";
    const usdcMint = "BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf";
    const trader = "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib";
    const memo = JSON.stringify({
      v: 1,
      kind: "hlo_devnet_fill",
      builder,
      market: "SOL",
      side: "long",
      notional_1e6: "200000000",
      fee_1e6: "100000",
    });

    const validTx: RawFlightTx = {
      signature: "devnetSig1",
      slot: 400_000_000,
      blockTime: 1_796_184_200,
      err: null,
      logMessages: [],
      instructions: [
        {
          programId: SPL_TOKEN_PROGRAM_ID,
          parsed: {
            type: "transferChecked",
            info: {
              destination: builderAta,
              authority: trader,
              mint: usdcMint,
              tokenAmount: { amount: "100000" },
            },
          },
        },
        { programId: SPL_MEMO_PROGRAM_ID, parsed: memo },
      ],
      innerInstructions: [],
    };

    const fills = parseDevnetFillsFromTx(validTx, { builderAuthority: builder, builderUsdcAta: builderAta, usdcMint });
    expect(fills).toHaveLength(1);
    expect(fills[0].signerWallet).toBe(trader);
    expect(fills[0].collectedFeeMicroUsdc).toBe(100_000n);
    expect(fills[0].tradeAmountMicroUsdc).toBe(200_000_000n);

    // Memo without actual SPL transfer to builderAta must be ignored
    const spoofedTx: RawFlightTx = {
      ...validTx,
      signature: "spoofSig",
      instructions: [{ programId: SPL_MEMO_PROGRAM_ID, parsed: memo }],
    };
    expect(parseDevnetFillsFromTx(spoofedTx, { builderAuthority: builder, builderUsdcAta: builderAta, usdcMint })).toHaveLength(0);
  });
});
