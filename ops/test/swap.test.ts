import { encodePubkey } from "@hlo/calc";
import { address, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  applySlippageMinOut,
  buildRaydiumCpmmSwapIx,
  quoteBuybackWithFallback,
  quoteJupiter,
  quoteRaydiumCpmmMath,
  RAYDIUM_CPMM_PROGRAM_ID,
  RAYDIUM_SWAP_BASE_INPUT_DISC,
  type RaydiumPoolConfig,
} from "../src/swap.js";
import { splitBuilderUsdc10_90 } from "../src/sweep.js";

const mkAddr = (n: number): Address => address(encodePubkey(new Uint8Array(32).fill(n)));

const POOL: RaydiumPoolConfig = {
  poolState: mkAddr(1),
  ammConfig: mkAddr(2),
  token0Vault: mkAddr(3),
  token1Vault: mkAddr(4),
  token0Mint: mkAddr(5), // USDC
  token1Mint: mkAddr(6), // HLO
  observationState: mkAddr(7),
  tradeFeeRate: 2500n, // 0.25%
};

describe("Jupiter + direct Raydium CPMM fallback & slippage safety (Guardrail #4)", () => {
  it("uses Jupiter api.jup.ag with x-api-key and enforces slippage floor", async () => {
    let seenKey: string | null = null;
    const mockFetch: typeof fetch = async (_url, init) => {
      seenKey = (init?.headers as Record<string, string>)["x-api-key"] ?? null;
      return new Response(
        JSON.stringify({ outAmount: "10000000000", otherAmountThreshold: "9900000000" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const q = await quoteJupiter({
      apiUrl: "https://api.jup.ag/swap/v1",
      apiKey: "test-free-key",
      inputMint: POOL.token0Mint,
      outputMint: POOL.token1Mint,
      amountIn: 5_000_000n,
      slippageBps: 100,
      fetchFn: mockFetch,
    });
    expect(seenKey).toBe("test-free-key");
    expect(q.venue).toBe("jupiter");
    expect(q.minOut).toBe(9_900_000_000n);

    // Reject a tampered/unsafe Jupiter quote whose threshold violates slippageBps
    const badFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ outAmount: "10000000000", otherAmountThreshold: "1" }), { status: 200 });
    await expect(
      quoteJupiter({
        apiUrl: "https://api.jup.ag/swap/v1",
        inputMint: POOL.token0Mint,
        outputMint: POOL.token1Mint,
        amountIn: 5_000_000n,
        slippageBps: 100,
        fetchFn: badFetch,
      }),
    ).rejects.toThrow(/violates slippage floor/);
  });

  it("falls back automatically to direct Raydium CPMM swap_base_input when Jupiter rejects small pool", async () => {
    const failingJup: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Could not find any route" }), { status: 400 });

    const q = await quoteBuybackWithFallback({
      jupiterApiUrl: "https://api.jup.ag/swap/v1",
      raydiumPool: POOL,
      getTokenBalance: async (v) => (v === POOL.token0Vault ? 50_000_000n : 10_000_000_000_000n), // $50 USDC / 10,000 HLO
      inputMint: POOL.token0Mint,
      outputMint: POOL.token1Mint,
      amountIn: 5_000_000n, // $5 USDC
      slippageBps: 100,
      fetchFn: failingJup,
    });

    expect(q.venue).toBe("raydium-cpmm");
    expect(q.expectedOut).toBeGreaterThan(900_000_000_000n); // ~907 HLO
    expect(q.minOut).toBe(applySlippageMinOut(q.expectedOut, 100));

    const ix = await buildRaydiumCpmmSwapIx({
      payer: mkAddr(10),
      pool: POOL,
      inputMint: POOL.token0Mint,
      userInputAta: mkAddr(11),
      userOutputAta: mkAddr(12),
      amountIn: 5_000_000n,
      minOut: q.minOut,
    });
    expect(ix.programAddress).toBe(RAYDIUM_CPMM_PROGRAM_ID);
    expect(ix.accounts).toHaveLength(13);
    expect(ix.accounts![6].address).toBe(POOL.token0Vault);
    expect(ix.accounts![7].address).toBe(POOL.token1Vault);
    expect(Array.from(ix.data!.slice(0, 8))).toEqual([143, 190, 90, 218, 196, 30, 51, 222]);
    expect(Array.from(ix.data!.slice(0, 8))).toEqual(Array.from(RAYDIUM_SWAP_BASE_INPUT_DISC));
    const dv = new DataView(ix.data!.buffer, ix.data!.byteOffset, ix.data!.byteLength);
    expect(dv.getBigUint64(8, true)).toBe(5_000_000n);
    expect(dv.getBigUint64(16, true)).toBe(q.minOut);
  });

  it("Raydium CPMM math & 10/90 builder USDC split conserve exact atomic units", () => {
    const m = quoteRaydiumCpmmMath({
      amountIn: 10_000_000n,
      inputReserve: 100_000_000n,
      outputReserve: 10_000_000_000_000n,
      tradeFeeRate: 2500n,
      slippageBps: 50,
    });
    expect(m.expectedOut).toBeGreaterThan(0n);
    expect(m.minOut).toBeLessThan(m.expectedOut);

    const s = splitBuilderUsdc10_90(9_999_999n);
    expect(s.admin + s.buyback).toBe(9_999_999n);
    expect(s.admin).toBe(999_999n);
    expect(s.buyback).toBe(9_000_000n);
  });
});
