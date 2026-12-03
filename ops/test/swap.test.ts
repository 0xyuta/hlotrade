import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodePubkey } from "@hlo/calc";
import { address, createSolanaRpc, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { EpochPriceSampler, medianBigInt, normalizeMarketSymbol, PhoenixMarkPriceBuffer } from "../src/price-oracle.js";
import { Store } from "../src/store.js";
import {
  applySlippageMinOut,
  buildRaydiumCpmmSwapIx,
  computeHloSpotPriceMicroUsdc,
  fetchRaydiumHloPriceMicroUsdc,
  quoteBuybackWithFallback,
  quoteJupiter,
  quoteRaydiumCpmmMath,
  RAYDIUM_CPMM_PROGRAM_ID,
  RAYDIUM_SWAP_BASE_INPUT_DISC,
  resolvePoolVaults,
  resolveSwapVaults,
  type RaydiumPoolConfig,
} from "../src/swap.js";
import { splitBuilderUsdc10_90 } from "../src/sweep.js";

const mkAddr = (n: number): Address => address(encodePubkey(new Uint8Array(32).fill(n)));

const USDC_MINT = mkAddr(5);
const HLO_MINT = mkAddr(6);

// Pool with token0 = USDC, token1 = HLO (matching our live Devnet pool!)
const POOL_USDC_FIRST: RaydiumPoolConfig = {
  poolState: mkAddr(1),
  ammConfig: mkAddr(2),
  token0Vault: mkAddr(3),
  token1Vault: mkAddr(4),
  token0Mint: USDC_MINT,
  token1Mint: HLO_MINT,
  observationState: mkAddr(7),
  tradeFeeRate: 2500n,
};

// Flipped pool with token0 = HLO, token1 = USDC
const POOL_HLO_FIRST: RaydiumPoolConfig = {
  ...POOL_USDC_FIRST,
  token0Mint: HLO_MINT,
  token1Mint: USDC_MINT,
};

// Live Devnet pool seeded on Day 1 (500 Devnet-USDC / 10,000 HLO = $0.05)
const LIVE_DEVNET_USDC = address("BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf");
const LIVE_DEVNET_HLO = address("H5NDUj5UwdcgMbyh2vdtmi5RnYgiN41N9i3YQu79tTbd");
const LIVE_DEVNET_POOL: RaydiumPoolConfig = {
  programId: address("CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW"),
  poolState: address("2rfLgRmQpikQXFe6K5Fy8RJ8cXYZhuGXyFyxnt2dNBN9"),
  ammConfig: address("9zSzfkYy6awexsHvmggeH36pfVUdDGyCcwmjT3AQPBj6"),
  token0Vault: address("FDXs7GDzEM6MSA2uTYacsph9ZwvwRbbL8CWYrj9eCp8G"),
  token1Vault: address("4K6pujHrxBKLyxrsbJri3Z8YYRKL6tdWNTLEQ2Y9zqCg"),
  token0Mint: LIVE_DEVNET_USDC,
  token1Mint: LIVE_DEVNET_HLO,
  observationState: address("94mvVUqRpkcx24SUqoP6A4CQbqqY1hFoXmYsNDeN1Snd"),
  tradeFeeRate: 2500n,
};

describe("Dynamic Raydium CPMM vault resolution & HLO spot/TWAP price (Critical Catch #1)", () => {
  it("resolves usdcVault/hloVault dynamically in BOTH token0/token1 orderings and rejects mismatched mints", () => {
    const a = resolvePoolVaults(POOL_USDC_FIRST, USDC_MINT, HLO_MINT);
    expect(a.hloIsToken0).toBe(false);
    expect(a.usdcVault).toBe(POOL_USDC_FIRST.token0Vault);
    expect(a.hloVault).toBe(POOL_USDC_FIRST.token1Vault);

    const b = resolvePoolVaults(POOL_HLO_FIRST, USDC_MINT, HLO_MINT);
    expect(b.hloIsToken0).toBe(true);
    expect(b.hloVault).toBe(POOL_HLO_FIRST.token0Vault);
    expect(b.usdcVault).toBe(POOL_HLO_FIRST.token1Vault);

    expect(() => resolvePoolVaults(POOL_USDC_FIRST, mkAddr(99), HLO_MINT)).toThrow(/do not match/);
    expect(() => resolveSwapVaults(POOL_USDC_FIRST, USDC_MINT, mkAddr(99))).toThrow(/does not match/);
  });

  it("computes exact $0.05 (50_000 micro-USDC) for 500 USDC / 10,000 HLO — never inverted $20.00", () => {
    const px = computeHloSpotPriceMicroUsdc({
      usdcReserve: 500_000_000n, // 500 USDC (6 dec)
      hloReserve: 10_000_000_000_000n, // 10,000 HLO (9 dec)
    });
    expect(px).toBe(50_000n);
  });

  it("reads the LIVE Solana Devnet Raydium CPMM pool and returns non-inverted price in [$0.01, $1.00]", async () => {
    const rpc = createSolanaRpc("https://api.devnet.solana.com");
    const spot = await fetchRaydiumHloPriceMicroUsdc({
      rpc,
      pool: LIVE_DEVNET_POOL,
      usdcMint: LIVE_DEVNET_USDC,
      hloMint: LIVE_DEVNET_HLO,
    });
    expect(spot.hloIsToken0).toBe(false);
    expect(spot.usdcReserve).toBeGreaterThanOrEqual(500_000_000n);
    expect(spot.hloReserve).toBeGreaterThan(0n);
    // Initial pool is 500 USDC / 10,000 HLO = 50_000 micro-USDC ($0.05) and moves with live Devnet buybacks/swaps;
    // must stay in [$0.01, $1.00] (never inverted ~$20.00 = 20_000_000 micro-USDC).
    expect(spot.priceMicroUsdc).toBeGreaterThanOrEqual(10_000n);
    expect(spot.priceMicroUsdc).toBeLessThanOrEqual(1_000_000n);
  }, 20_000);

  it("EpochPriceSampler computes median price clamped >= P_min and PhoenixMarkPriceBuffer normalizes symbols", () => {
    expect(medianBigInt([100_000n, 50_000n, 200_000n])).toBe(100_000n);
    expect(medianBigInt([50_000n, 70_000n])).toBe(60_000n);
    expect(normalizeMarketSymbol("SOL-PERP")).toBe("SOL");
    expect(normalizeMarketSymbol("btc/usdc")).toBe("BTC");

    const dir = mkdtempSync(path.join(tmpdir(), "hlo-price-sampler-"));
    try {
      const sampler = new EpochPriceSampler(new Store(dir));
      sampler.recordSample(1010, 10_000n); // flash dump $0.01
      sampler.recordSample(1060, 20_000n);
      sampler.recordSample(1120, 30_000n);
      // Median is 20_000 -> clamped to P_min = 50_000!
      expect(
        sampler.medianPriceForEpoch({ epochStartSec: 1000, epochEndSec: 1300, pMinMicroUsdc: 50_000n }),
      ).toBe(50_000n);

      sampler.recordSample(1400, 80_000n);
      sampler.recordSample(1450, 120_000n);
      sampler.recordSample(1500, 100_000n);
      expect(
        sampler.medianPriceForEpoch({ epochStartSec: 1300, epochEndSec: 1600, pMinMicroUsdc: 50_000n }),
      ).toBe(100_000n);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const buf = new PhoenixMarkPriceBuffer({ fetcher: async () => new Map() });
    buf.record("SOL", { tsSec: 1000, price1e6: 149_000_000n }, 1000);
    buf.record("SOL", { tsSec: 1010, price1e6: 152_000_000n }, 1010);
    buf.record("SOL", { tsSec: 1020, price1e6: 155_000_000n }, 1020);
    // Earliest price >= expiry (1005) is 1010 ($152)
    expect(buf.getSettlementPrice("SOL-PERP", 1005, 1025)).toEqual({ tsSec: 1010, price1e6: 152_000_000n });
    expect(buf.getSettlementPrice("SOL-PERP", 1050, 1025)).toBeNull(); // not expired yet
  });
});

describe("Jupiter + direct Raydium CPMM fallback & slippage safety", () => {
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
      inputMint: USDC_MINT,
      outputMint: HLO_MINT,
      amountIn: 5_000_000n,
      slippageBps: 100,
      fetchFn: mockFetch,
    });
    expect(seenKey).toBe("test-free-key");
    expect(q.venue).toBe("jupiter");
    expect(q.minOut).toBe(9_900_000_000n);

    const badFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ outAmount: "10000000000", otherAmountThreshold: "1" }), { status: 200 });
    await expect(
      quoteJupiter({
        apiUrl: "https://api.jup.ag/swap/v1",
        inputMint: USDC_MINT,
        outputMint: HLO_MINT,
        amountIn: 5_000_000n,
        slippageBps: 100,
        fetchFn: badFetch,
      }),
    ).rejects.toThrow(/violates slippage floor/);
  });

  it("falls back automatically to dynamic-vault Raydium CPMM swap_base_input in BOTH pool orderings", async () => {
    const failingJup: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Could not find any route" }), { status: 400 });

    for (const pool of [POOL_USDC_FIRST, POOL_HLO_FIRST]) {
      const { usdcVault, hloVault } = resolvePoolVaults(pool, USDC_MINT, HLO_MINT);
      const q = await quoteBuybackWithFallback({
        jupiterApiUrl: "https://api.jup.ag/swap/v1",
        raydiumPool: pool,
        getTokenBalance: async (v) => (v === usdcVault ? 500_000_000n : 10_000_000_000_000n),
        inputMint: USDC_MINT,
        outputMint: HLO_MINT,
        amountIn: 5_000_000n, // $5 USDC -> ~98.76 HLO at $0.05
        slippageBps: 100,
        fetchFn: failingJup,
      });

      expect(q.venue).toBe("raydium-cpmm");
      expect(q.expectedOut).toBeGreaterThan(95_000_000_000n);
      expect(q.expectedOut).toBeLessThan(100_000_000_000n);
      expect(q.minOut).toBe(applySlippageMinOut(q.expectedOut, 100));

      const ix = await buildRaydiumCpmmSwapIx({
        payer: mkAddr(10),
        pool,
        inputMint: USDC_MINT,
        outputMint: HLO_MINT,
        userInputAta: mkAddr(11),
        userOutputAta: mkAddr(12),
        amountIn: 5_000_000n,
        minOut: q.minOut,
      });
      expect(ix.programAddress).toBe(RAYDIUM_CPMM_PROGRAM_ID);
      expect(ix.accounts).toHaveLength(13);
      expect(ix.accounts![6].address).toBe(usdcVault);
      expect(ix.accounts![7].address).toBe(hloVault);
      expect(Array.from(ix.data!.slice(0, 8))).toEqual(Array.from(RAYDIUM_SWAP_BASE_INPUT_DISC));
    }
  });

  it("Raydium CPMM math & 10/90 builder USDC split conserve exact atomic units", () => {
    const m = quoteRaydiumCpmmMath({
      amountIn: 10_000_000n,
      inputReserve: 500_000_000n,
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
