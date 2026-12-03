// @vitest-environment jsdom
import { buildTree, parseTableCsv, splitClaim90_10, type Addr, type Hash32 } from "@hlo/calc";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from "@solana/kit";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import mainnetJson from "../src/config/mainnet.json" with { type: "json" };
import { buildDevnetFillIxs, SPL_MEMO_PROGRAM_ID } from "../src/phoenix/devnetTrade";
import { handleDevnetFaucet, resetFaucetRateLimitCacheForTests } from "../worker/faucet";
import { ConfigProvider } from "../src/config/context";
import { validateConfig, type AppConfig, type RaydiumPoolAppConfig } from "../src/config/validate";
import { userBucket, verifyUserProof } from "../src/rewards/files";
import { computeYoursView } from "../src/rewards/useRewards";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  buildClaimIxs,
  buildClaimStakingRewardsIxs,
  buildUnstakeIxs,
  previewPendingStakingRewards,
  type HloOnChainState,
} from "../src/solana/hloProgram";
import {
  buildRaydiumCpmmSwapIx,
  computeHloSpotPriceMicroUsdc,
  quoteRaydiumCpmmMath,
  quoteSwap,
  RAYDIUM_CPMM_PROGRAM_ID,
  resolveRaydiumSwapVaults,
} from "../src/swap/client";
import { BotsScreen } from "../src/ui/bots/BotsScreen";
import { groupMinuteRows } from "../src/ui/explore/ExploreScreen";
import { SwapScreen } from "../src/ui/swap/SwapScreen";
import { TokenomicsScreen } from "../src/ui/tokenomics/TokenomicsScreen";
import { SessionProvider } from "../src/wallet/session";
import {
  assertTxSizeWithinLimit,
  buildComputeBudgetIxs,
  CLAIM_CU,
  SOLANA_MAX_TX_BYTES,
} from "../src/wallet/tx";
import { handleJupiterProxy } from "../worker/jupiter";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MAINNET_CFG = (() => {
  const res = validateConfig(mainnetJson);
  if (res.kind !== "ok") throw new Error(res.kind);
  return res.config;
})();

const DEMO_USER = address("82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib");
const POOL_FIXTURE: RaydiumPoolAppConfig = {
  poolState: "FDLjEkpLLMRQTzyFcyQ5BbW5dB5SC1A2Uwh9LPPrhSg2",
  ammConfig: "D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2",
  token0Vault: "D82h7u758c3zkyx8LSQN6Sx7QRaf9GyK3skEP99eiGhe",
  token1Vault: "3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515",
  token0Mint: MAINNET_CFG.usdcMint,
  token1Mint: MAINNET_CFG.hloMint,
  observationState: "J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE",
  tradeFeeRate: 2500,
};

describe("Lean @solana/kit HLO program client + ATA safety + tx size", () => {
  it("prepends idempotent HLO ATA creation on claim, unstake, and claim_staking_rewards when absent", async () => {
    const pid = address(MAINNET_CFG.programId);
    const mint = address(MAINNET_CFG.hloMint);
    const proof: Hash32[] = Array.from({ length: 12 }, (_, i) =>
      `0x${(i + 1).toString(16).padStart(64, "0")}` as Hash32,
    );

    const claimWithoutAta = await buildClaimIxs({
      user: DEMO_USER,
      entitlement: 5_000_000_000n,
      proof,
      programId: pid,
      hloMint: mint,
      hloAtaExists: false,
    });
    expect(claimWithoutAta).toHaveLength(2);
    expect(claimWithoutAta[0].programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(claimWithoutAta[0].data?.[0]).toBe(1); // CreateIdempotent
    expect(claimWithoutAta[1].programAddress).toBe(pid);

    const claimWithAta = await buildClaimIxs({
      user: DEMO_USER,
      entitlement: 5_000_000_000n,
      proof,
      programId: pid,
      hloMint: mint,
      hloAtaExists: true,
    });
    expect(claimWithAta).toHaveLength(1);

    // Verify full compiled v0 tx (with compute budget + ATA create + 12-level proof) fits well under 1232 bytes
    const fullIxs = [...buildComputeBudgetIxs(CLAIM_CU), ...claimWithoutAta];
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayer(DEMO_USER, tx),
      (tx) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 100n },
          tx,
        ),
      (tx) => appendTransactionMessageInstructions(fullIxs, tx),
    );
    const wire = new Uint8Array(getTransactionEncoder().encode(compileTransaction(msg)));
    expect(wire.length).toBeLessThanOrEqual(SOLANA_MAX_TX_BYTES);
    expect(() => assertTxSizeWithinLimit(wire)).not.toThrow();

    const unstakeNoAta = await buildUnstakeIxs({
      user: DEMO_USER,
      amount: 1_000_000_000n,
      programId: pid,
      hloMint: mint,
      hloAtaExists: false,
    });
    expect(unstakeNoAta[0].programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ID);

    const claimStakeNoAta = await buildClaimStakingRewardsIxs({
      user: DEMO_USER,
      programId: pid,
      hloMint: mint,
      hloAtaExists: false,
    });
    expect(claimStakeNoAta[0].programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ID);
  });

  it("verifies Merkle proofs client-side and computes 90/10 refining accurately", () => {
    const u1 = DEMO_USER as string as Addr;
    const u2 = "3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515" as Addr;
    const tree = buildTree(
      new Map<Addr, bigint>([
        [u1, 10_000_000_000n],
        [u2, 2_500_000_000n],
      ]),
    );
    const p1 = tree.proofs.get(u1)!;
    expect(userBucket(u1)).toMatch(/^[0-9a-f]{2}$/);

    const entry = {
      entitlement: p1.entitlement.toString(),
      fees: "500000",
      mined: "8000000000",
      fromVault: "2000000000",
      refined: "0",
      points: "500000",
      proof: p1.proof,
    };
    expect(verifyUserProof(tree.root, u1, entry)).toBe(true);
    expect(verifyUserProof(tree.root, u1, { ...entry, entitlement: "99999999999" })).toBe(false);

    const chain: HloOnChainState = {
      initialized: true,
      configPda: DEMO_USER,
      stakeVaultPda: DEMO_USER,
      rewardVaultPda: DEMO_USER,
      mintSupply: 10_000_000_000_000n,
      userClaimed: 2_000_000_000n,
      userStake: null,
      hloBalance: 0n,
      hloAtaExists: false,
      usdcBalance: 0n,
      usdcAtaExists: false,
      config: {
        authority: DEMO_USER,
        poster: DEMO_USER,
        treasury: DEMO_USER,
        hloMint: address(MAINNET_CFG.hloMint),
        stakeVault: DEMO_USER,
        rewardVault: DEMO_USER,
        epochLaunchTime: 1_700_000_000n,
        epochSeconds: 300n,
        eMax: 62_500_000_000n,
        pMinMicroUsdc: 50_000n,
        launchTime: 1_700_000_000n,
        hasSettled: true,
        paused: false,
        latestEpoch: 42n,
        latestMinute: 42n,
        latestSlot: 300_000_000n,
        latestRoot: tree.root,
        latestTotalEntitled: 12_500_000_000n,
        cumulativeEmissionCap: 12_500_000_000n,
        totalClaimedGross: 2_000_000_000n,
        totalPaid: 1_800_000_000n,
        totalRefined: 200_000_000n,
        totalBurned: 0n,
        totalStaked: 0n,
        accPerShare: 0n,
        undrippedRewards: 0n,
        rewardBalance: 0n,
        lastDripTs: 1_700_000_000n,
      },
    };

    const view = computeYoursView({ user: u1, chain, entry, fileRoot: tree.root });
    expect(view.grossClaimable).toBe(8_000_000_000n);
    const split = splitClaim90_10(8_000_000_000n);
    expect(view.paid).toBe(split.paid);
    expect(view.refined).toBe(split.refined);
    expect(view.canClaim).toBe(true);
  });

  it("guards totalStaked === 0 in tail-drip staking preview and drips smoothly when staked", () => {
    const empty = previewPendingStakingRewards(
      {
        totalStaked: 0n,
        accPerShare: 0n,
        undrippedRewards: 500_000_000_000n,
        rewardBalance: 500_000_000_000n,
        lastDripTs: 1_000n,
      },
      { user: DEMO_USER, staked: 0n, debt: 0n, owed: 0n },
      1_000n + 86_400n,
    );
    expect(empty).toBe(0n);

    const halfDay = previewPendingStakingRewards(
      {
        totalStaked: 100_000_000_000n,
        accPerShare: 0n,
        undrippedRewards: 500_000_000_000n,
        rewardBalance: 500_000_000_000n,
        lastDripTs: 1_000n,
      },
      { user: DEMO_USER, staked: 100_000_000_000n, debt: 0n, owed: 0n },
      1_000n + 43_200n,
    );
    expect(halfDay).toBe(250_000_000_000n);
  });
});

describe("Cloudflare Worker Jupiter proxy & browser Swap fallback", () => {
  it("proxies /api/jup/quote and /api/jup/swap with server-side API key only", async () => {
    const calls: { url: string; headers: HeadersInit | undefined; method?: string }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), headers: init?.headers, method: init?.method });
      if (String(input).includes("/quote")) {
        return new Response(JSON.stringify({ outAmount: "1000000000", otherAmountThreshold: "990000000" }), { status: 200 });
      }
      return new Response(JSON.stringify({ swapTransaction: "AQAAAA==" }), { status: 200 });
    };

    const qReq = new Request(
      `https://app.hlotrade.xyz/api/jup/quote?inputMint=${MAINNET_CFG.usdcMint}&outputMint=${MAINNET_CFG.hloMint}&amount=1000000&slippageBps=100`,
    );
    const qRes = await handleJupiterProxy(qReq, { JUPITER_API_KEY: "secret-server-key" }, fakeFetch);
    expect(qRes.status).toBe(200);
    expect((calls[0].headers as Record<string, string>)["x-api-key"]).toBe("secret-server-key");

    const badReq = new Request("https://app.hlotrade.xyz/api/jup/quote?inputMint=bad&outputMint=bad&amount=0");
    expect((await handleJupiterProxy(badReq, {}, fakeFetch)).status).toBe(400);

    const swapReq = new Request("https://app.hlotrade.xyz/api/jup/swap", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: { outAmount: "1000" }, userPublicKey: DEMO_USER }),
    });
    const sRes = await handleJupiterProxy(swapReq, { JUPITER_API_KEY: "secret-server-key" }, fakeFetch);
    expect(sRes.status).toBe(200);
    expect((calls[1].headers as Record<string, string>)["x-api-key"]).toBe("secret-server-key");
  });

  it("falls back from Jupiter proxy to direct Raydium CPMM with strict minOut", async () => {
    const failFetch: typeof fetch = async () => new Response(JSON.stringify({ error: "No route" }), { status: 404 });

    // Without raydiumPool configured -> clean unavailable fallback
    const noPool = await quoteSwap({
      config: MAINNET_CFG,
      side: "buy",
      amountIn: 5_000_000n,
      slippageBps: 100,
      fetchFn: failFetch,
    });
    expect(noPool.kind).toBe("unavailable");

    // With raydiumPool configured -> automatic Raydium CPMM quote + 13-account ix
    const cfgWithPool: AppConfig = { ...MAINNET_CFG, raydiumPool: POOL_FIXTURE };
    const withPool = await quoteSwap({
      config: cfgWithPool,
      side: "buy",
      amountIn: 5_000_000n, // 5 USDC
      slippageBps: 100,
      fetchFn: failFetch,
      readReserves: async () => ({
        inputReserve: 50_000_000n, // 50 USDC
        outputReserve: 10_000_000_000_000n, // 10,000 HLO
      }),
    });
    expect(withPool.kind).toBe("quote");
    if (withPool.kind === "quote") {
      expect(withPool.quote.venue).toBe("raydium-cpmm");
      const math = quoteRaydiumCpmmMath({
        amountIn: 5_000_000n,
        inputReserve: 50_000_000n,
        outputReserve: 10_000_000_000_000n,
        tradeFeeRate: 2500n,
        slippageBps: 100,
      });
      expect(withPool.quote.expectedOut).toBe(math.expectedOut);
      expect(withPool.quote.minOut).toBe(math.minOut);

      const ix = await buildRaydiumCpmmSwapIx({
        payer: DEMO_USER,
        pool: POOL_FIXTURE,
        inputMint: address(MAINNET_CFG.usdcMint),
        userInputAta: DEMO_USER,
        userOutputAta: DEMO_USER,
        amountIn: 5_000_000n,
        minOut: withPool.quote.minOut,
      });
      expect(ix.programAddress).toBe(RAYDIUM_CPMM_PROGRAM_ID);
      expect(ix.accounts).toHaveLength(13);
      expect(ix.data).toHaveLength(24);
    }
  });

  it("resolves flipped Raydium CPMM vaults (token0 = Devnet-USDC, token1 = HLO) dynamically and quotes ~$0.05/HLO", async () => {
    const dv = validateConfig(devnetJson);
    if (dv.kind !== "ok" || !dv.config.raydiumPool) throw new Error("devnet pool missing");
    const pool = dv.config.raydiumPool;

    // Live Devnet pool has token0 = Devnet-USDC, token1 = HLO
    expect(pool.token0Mint).toBe(dv.config.usdcMint);
    expect(pool.token1Mint).toBe(dv.config.hloMint);

    // Buy HLO (USDC -> HLO): inputVault must be token0Vault (USDC), outputVault token1Vault (HLO)
    const buyVaults = resolveRaydiumSwapVaults(pool, address(dv.config.usdcMint), address(dv.config.hloMint));
    expect(buyVaults.zeroForOne).toBe(true);
    expect(buyVaults.inputVault).toBe(address(pool.token0Vault));
    expect(buyVaults.outputVault).toBe(address(pool.token1Vault));

    // Sell HLO (HLO -> USDC): inputVault must be token1Vault (HLO), outputVault token0Vault (USDC)
    const sellVaults = resolveRaydiumSwapVaults(pool, address(dv.config.hloMint), address(dv.config.usdcMint));
    expect(sellVaults.zeroForOne).toBe(false);
    expect(sellVaults.inputVault).toBe(address(pool.token1Vault));
    expect(sellVaults.outputVault).toBe(address(pool.token0Vault));

    // Spot price for 500 USDC / 10,000 HLO must be 50_000 micro-USDC ($0.05), never inverted $20.00
    expect(computeHloSpotPriceMicroUsdc(500_000_000n, 10_000_000_000_000n)).toBe(50_000n);

    // Buying with 1 USDC at $0.05/HLO should quote ~19.9 HLO (around 19.9e9 raw units), not 0.05 HLO
    const buyQuote = await quoteSwap({
      config: dv.config,
      side: "buy",
      amountIn: 1_000_000n,
      slippageBps: 100,
      readReserves: async () => ({
        inputReserve: 500_000_000n,
        outputReserve: 10_000_000_000_000n,
      }),
    });
    expect(buyQuote.kind).toBe("quote");
    if (buyQuote.kind === "quote") {
      expect(buyQuote.quote.expectedOut).toBeGreaterThan(19_500_000_000n);
      expect(buyQuote.quote.expectedOut).toBeLessThan(20_000_000_000n);
      const ix = await buildRaydiumCpmmSwapIx({
        payer: DEMO_USER,
        pool,
        inputMint: address(dv.config.usdcMint),
        outputMint: address(dv.config.hloMint),
        userInputAta: DEMO_USER,
        userOutputAta: DEMO_USER,
        amountIn: 1_000_000n,
        minOut: buyQuote.quote.minOut,
      });
      // Accounts 6 & 7 are inputVault & outputVault
      expect(ix.accounts?.[6].address).toBe(address(pool.token0Vault));
      expect(ix.accounts?.[7].address).toBe(address(pool.token1Vault));
    }
  });
});

describe("Day 5 screens & Explore grouping", () => {
  it("groups Explore CSV rows by minute descending and flags popped minutes", () => {
    const csv = [
      "minute,user,fee",
      "10,3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515,250000",
      `10,${DEMO_USER},500000`,
      `11,${DEMO_USER},100000`,
    ].join("\n");
    const grouped = groupMinuteRows(parseTableCsv(csv), new Set([10]));
    expect(grouped).toHaveLength(2);
    expect(grouped[0].minute).toBe(11);
    expect(grouped[0].popped).toBe(false);
    expect(grouped[1].minute).toBe(10);
    expect(grouped[1].popped).toBe(true);
    expect(grouped[1].totalFee).toBe(750000n);
  });

  it("renders SwapScreen popup, TokenomicsScreen, and BotsScreen cleanly", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null, null] } }), { status: 200 }));

    render(
      <ConfigProvider value={MAINNET_CFG}>
        <SessionProvider>
          <SwapScreen />
          <TokenomicsScreen />
          <BotsScreen />
        </SessionProvider>
      </ConfigProvider>,
    );

    expect(screen.getByText(/Buy HLO/i)).toBeTruthy();
    expect(screen.getByText(/Predict anything with friends\. Win the pot, or mine HLO\./i)).toBeTruthy();
    expect(screen.getByText(/Mine with your own Solana bot/i)).toBeTruthy();
    expect(screen.getByText(/Download sample bot/i)).toBeTruthy();
  });

  it("validates devnet.json, builds Devnet SPL fee + memo fill txs, and guards /api/faucet", async () => {
    const dv = validateConfig(devnetJson);
    expect(dv.kind).toBe("ok");
    if (dv.kind === "ok") {
      expect(dv.config.cluster).toBe("devnet");
      expect(dv.config.popOdds).toBe(60);
      expect(dv.config.raydiumPool?.programId).toBe("CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW");
      const built = await buildDevnetFillIxs({
        authority: DEMO_USER,
        builder: dv.config.builder,
        usdcMint: dv.config.usdcMint,
        builderFeeBps: dv.config.builderFeeBps,
        symbol: "SOL",
        orderKind: "market",
        isLong: true,
        priceUsd: 200,
        baseUnits: "1",
        notionalUsd: 200,
      });
      expect(built.instructions).toHaveLength(3);
      expect(built.feeMicroUsdc).toBe(100_000n); // 5 bps of $200 = $0.10
      expect(built.instructions[2].programAddress).toBe(SPL_MEMO_PROGRAM_ID);
    }

    // Faucet must refuse non-devnet and invalid wallets
    const prodRes = await handleDevnetFaucet(
      new Request("https://app.hlotrade.xyz/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: DEMO_USER }),
      }),
      { HLO_NETWORK: "solana" },
    );
    expect(prodRes.status).toBe(404);

    const badWalletRes = await handleDevnetFaucet(
      new Request("https://app.hlotrade.xyz/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: "not-a-wallet" }),
      }),
      { HLO_NETWORK: "devnet", DEVNET_FAUCET_KEY: "[]", DEVNET_USDC_MINT: devnetJson.usdcMint },
    );
    expect(badWalletRes.status).toBe(400);

    // Rate limiting: second request for the same wallet within cooldown must return 429
    resetFaucetRateLimitCacheForTests();
    const r2Map = new Map<string, string>();
    const fakeBucket = {
      head: async (k: string) => (r2Map.has(k) ? {} : null),
      get: async (k: string) =>
        r2Map.has(k) ? { body: null, text: async () => r2Map.get(k)! } : null,
      put: async (k: string, v: string) => {
        r2Map.set(k, v);
        return {};
      },
    };
    const mkReq = () =>
      new Request("https://app.hlotrade.xyz/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
        body: JSON.stringify({ wallet: DEMO_USER }),
      });
    // First attempt passes rate limit (fails key length -> 500, but cooldown is recorded)
    const first = await handleDevnetFaucet(
      mkReq(),
      { HLO_NETWORK: "devnet", DEVNET_FAUCET_KEY: "[]", DEVNET_USDC_MINT: devnetJson.usdcMint, REGISTRY: fakeBucket },
      1_000_000,
    );
    expect(first.status).toBe(500);
    // Second immediate attempt hits 429 with Retry-After
    const second = await handleDevnetFaucet(
      mkReq(),
      { HLO_NETWORK: "devnet", DEVNET_FAUCET_KEY: "[]", DEVNET_USDC_MINT: devnetJson.usdcMint, REGISTRY: fakeBucket },
      1_001_000,
    );
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0);
    // Verify R2 persistence even after in-memory cache reset (isolate restart)
    resetFaucetRateLimitCacheForTests();
    const third = await handleDevnetFaucet(
      mkReq(),
      { HLO_NETWORK: "devnet", DEVNET_FAUCET_KEY: "[]", DEVNET_USDC_MINT: devnetJson.usdcMint, REGISTRY: fakeBucket },
      1_002_000,
    );
    expect(third.status).toBe(429);
  });
});
