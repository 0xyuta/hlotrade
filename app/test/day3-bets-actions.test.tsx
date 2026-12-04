// @vitest-environment jsdom
import { address, type Blockhash } from "@solana/kit";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import { ConfigProvider } from "../src/config/context";
import { validateConfig } from "../src/config/validate";
import {
  COMP_GTE,
  FORMAT_DUEL_1V1,
  FORMAT_GROUP_POT,
  MODE_CUSTOM_REFEREE,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
  STATUS_OPEN,
  STATUS_SETTLED,
  type BetAccountData,
} from "../src/solana/betsProgram";
import { decodeBase64Bytes } from "../src/solana/hloProgram";
import { BetDetailScreen, currentStage } from "../src/ui/bets/BetDetailScreen";
import { CreateBetModal } from "../src/ui/bets/CreateBetModal";
import { SessionProvider } from "../src/wallet/session";
import { SOLANA_MAX_TX_BYTES } from "../src/wallet/tx";
import {
  handleActionsManifest,
  handleBetAction,
  injectBetOgMeta,
  SOLANA_DEVNET_CAIP2,
  type WorkerBetSummary,
} from "../worker/actions";
import type { Env } from "../worker/env";
import { handle } from "../worker/index";

vi.mock("../src/phoenix/PhoenixProvider", () => {
  const markets = [
    { symbol: "SOL", name: "Solana", category: "crypto" as const, logoUri: null, status: "active", markPx: 145.5, indexPx: 145.4, prevDayPx: 140, fundingHourly: 0, openInterestUsd: 10_000_000, dayVolumeUsd: 50_000_000, maxLeverage: 20, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "NVDA", name: "Nvidia", category: "equities" as const, logoUri: null, status: "active", markPx: 135, indexPx: 135, prevDayPx: 132, fundingHourly: 0, openInterestUsd: 5_000_000, dayVolumeUsd: 20_000_000, maxLeverage: 10, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
  ];
  return {
    PhoenixProvider: ({ children }: { children: React.ReactNode }) => children,
    usePhoenix: () => ({
      client: {} as never,
      markets,
      ready: true,
      error: null,
      market: (sym: string) => markets.find((m) => m.symbol === sym) ?? null,
      price: (sym: string) => markets.find((m) => m.symbol === sym)?.markPx ?? null,
    }),
  };
});

const MOCK_BET_DETAIL = {
  betId: 7n,
  pubkey: "Bet7777777777777777777777777777777777777777",
  escrowVault: "Esc7777777777777777777777777777777777777777",
  title: "SOL above $160",
  format: "duel" as const,
  mode: "price" as const,
  status: "open" as const,
  creator: "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib",
  creatorSide: "yes" as const,
  duelStake: 25_000_000n,
  duelCounterparty: null,
  yesTotal: 25_000_000n,
  noTotal: 0n,
  totalPot: 25_000_000n,
  yesCount: 1,
  noCount: 0,
  lockTime: Math.floor(Date.now() / 1000) + 3600,
  expiryTime: Math.floor(Date.now() / 1000) + 7200,
  marketSymbol: "SOL",
  targetPrice1e6: 160_000_000n,
  comparator: "gte" as const,
  settledPrice1e6: 0n,
  winningSide: "none" as const,
  referees: [],
  refereeVotes: [],
  proposedOutcome: "none" as const,
  proposer: null,
  proposerSide: "none" as const,
  proposedAt: 0,
  forfeitWindowSecs: 0,
  refereeTimeoutSecs: 0,
  proofUrl: "",
  positions: [],
};

vi.mock("../src/bets/useBets", async (orig) => {
  const actual = await orig<typeof import("../src/bets/useBets")>();
  return {
    ...actual,
    useBetDetail: () => ({
      bet: MOCK_BET_DETAIL,
      betsConfig: null,
      loading: false,
      error: null,
      reload: async () => undefined,
    }),
    usePlayDollars: () => ({
      balance: 1_000_000_000n,
      loading: false,
      faucetBusy: false,
      faucetMsg: null,
      claimFreeDollars: async () => undefined,
      reload: async () => undefined,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DEVNET_CFG = (() => {
  const res = validateConfig(devnetJson);
  if (res.kind !== "ok") throw new Error(res.kind);
  return res.config;
})();

const CREATOR = address("82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib");
const FRIEND = address("3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515");
const REFEREE = address("FDLjEkpLLMRQTzyFcyQ5BbW5dB5SC1A2Uwh9LPPrhSg2");
const ZERO_ADDR = address("11111111111111111111111111111111");

function makeOnChainBet(overrides: Partial<BetAccountData> = {}): BetAccountData {
  return {
    pubkey: address("D82h7u758c3zkyx8LSQN6Sx7QRaf9GyK3skEP99eiGhe"),
    betId: 7n,
    creator: CREATOR,
    format: FORMAT_DUEL_1V1,
    mode: MODE_PHOENIX_PRICE,
    status: STATUS_OPEN,
    escrowVault: address("J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE"),
    title: "SOL above $160",
    marketSymbol: "SOL",
    targetPrice1e6: 160_000_000n,
    comparator: COMP_GTE,
    settledPrice1e6: 0n,
    settledPriceTs: 0n,
    duelStake: 25_000_000n,
    lockTime: 2_000_000_000n,
    expiryTime: 2_000_003_600n,
    forfeitWindowSecs: 0n,
    refereeTimeoutSecs: 0n,
    referees: [ZERO_ADDR, ZERO_ADDR, ZERO_ADDR],
    refereeCount: 0,
    refereeVotes: [0, 0, 0],
    yesTotal: 25_000_000n,
    noTotal: 0n,
    yesCount: 1,
    noCount: 0,
    duelCounterparty: ZERO_ADDR,
    creatorSide: SIDE_YES,
    proposedOutcome: 0,
    proposer: ZERO_ADDR,
    proposerSide: 0,
    proposedAt: 0n,
    disputedAt: 0n,
    proofUrl: "",
    winningSide: 0,
    settledAt: 0n,
    feeCollected: 0n,
    payoutPool: 0n,
    totalPaidOut: 0n,
    claimedWinningStake: 0n,
    ...overrides,
  };
}

function makeWorkerEnv(r2Files: Record<string, string | Uint8Array> = {}): Env {
  return {
    HLO_NETWORK: "devnet",
    PUBLIC_ORIGIN: "https://app.hlotrade.xyz",
    DEVNET_BETS_PROGRAM_ID: DEVNET_CFG.betsProgramId,
    DEVNET_USDC_MINT: DEVNET_CFG.usdcMint,
    ASSETS: {
      fetch: async () =>
        new Response(
          `<!doctype html><html><head><title>HLO</title><meta property="og:title" content="HLO" /><meta property="og:image" content="https://app.hlotrade.xyz/og-default.png" /></head><body><div id="root"></div></body></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        ),
    },
    REGISTRY: {
      head: async (key: string) => (key in r2Files ? {} : null),
      get: async (key: string) => {
        if (!(key in r2Files)) return null;
        const val = r2Files[key];
        if (val instanceof Uint8Array) {
          return {
            body: new ReadableStream({
              start(c) {
                c.enqueue(val);
                c.close();
              },
            }),
            httpMetadata: { contentType: key.endsWith(".png") ? "image/png" : "application/octet-stream" },
          };
        }
        return {
          body: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(val));
              c.close();
            },
          }),
          httpMetadata: { contentType: "application/json" },
          text: async () => val,
        };
      },
      put: async () => ({}),
    },
  };
}

describe("Cloudflare Worker Solana Actions v2 (Blinks) & OG unfurling", () => {
  it("serves GET and OPTIONS /actions.json with exact Solana Actions v2 headers and /bet/* rules", async () => {
    const opt = handleActionsManifest(new Request("https://app.hlotrade.xyz/actions.json", { method: "OPTIONS" }));
    expect(opt.status).toBe(204);
    expect(opt.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(opt.headers.get("X-Action-Version")).toBe("2.2");
    expect(opt.headers.get("X-Blockchain-Ids")).toBe(SOLANA_DEVNET_CAIP2);

    const res = handleActionsManifest(new Request("https://app.hlotrade.xyz/actions.json"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Expose-Headers")).toContain("X-Action-Version");
    expect(res.headers.get("X-Action-Version")).toBe("2.2");
    const json = (await res.json()) as { rules: { pathPattern: string; apiPath: string }[] };
    expect(json.rules[0]).toEqual({ pathPattern: "/predict/*", apiPath: "/api/actions/bet/*" });
    expect(json.rules).toContainEqual({ pathPattern: "/bet/*", apiPath: "/api/actions/bet/*" });
  });

  it("handles GET /api/actions/bet/:id for both 1-on-1 Duel and Group Pool with R2 & RPC fallback", async () => {
    const env = makeWorkerEnv({
      "devnet/bets/7.json": JSON.stringify({
        betId: "7",
        title: "SOL above $160",
        format: "duel",
        mode: "price",
        status: "open",
        creator: CREATOR,
        creatorSide: "yes",
        duelStake: "25000000",
        yesTotal: "25000000",
        noTotal: "0",
        yesCount: 1,
        noCount: 0,
        lockTime: 2_000_000_000,
        expiryTime: 2_000_003_600,
        marketSymbol: "SOL",
        targetPrice1e6: "160000000",
        comparator: "gte",
        winningSide: "none",
        referees: [],
      }),
    });

    const duelRes = await handleBetAction(
      new Request("https://app.hlotrade.xyz/api/actions/bet/7"),
      "7",
      env,
      { nowSec: () => 1_999_999_500 },
    );
    expect(duelRes.status).toBe(200);
    expect(duelRes.headers.get("X-Action-Version")).toBe("2.2");
    const duelBody = (await duelRes.json()) as {
      icon: string;
      title: string;
      label: string;
      links: { actions: { label: string; href: string }[] };
    };
    expect(duelBody.icon).toBe("https://app.hlotrade.xyz/blink-icon.png");
    expect(duelBody.title).toBe("SOL above $160");
    expect(duelBody.label).toBe("Back NO ($25)");
    expect(duelBody.links.actions[0].href).toBe("/api/actions/bet/7?side=no&amount=25");

    // Group Pool fallback directly to live on-chain RPC when R2 misses
    const groupRes = await handleBetAction(
      new Request("https://app.hlotrade.xyz/api/actions/bet/8"),
      "8",
      makeWorkerEnv(),
      {
        nowSec: () => 1_999_999_500,
        fetchBetOnChain: async () =>
          makeOnChainBet({
            betId: 8n,
            title: "Lakers win tonight",
            format: FORMAT_GROUP_POT,
            mode: MODE_CUSTOM_REFEREE,
            yesTotal: 30_000_000n,
            noTotal: 20_000_000n,
            yesCount: 2,
            noCount: 1,
          }),
      },
    );
    expect(groupRes.status).toBe(200);
    const groupBody = (await groupRes.json()) as {
      links: { actions: { label: string; href: string; parameters?: { name: string }[] }[] };
    };
    expect(groupBody.links.actions).toHaveLength(2);
    expect(groupBody.links.actions[0].label).toBe("Predict YES");
    expect(groupBody.links.actions[1].label).toBe("Predict NO");
    expect(groupBody.links.actions[0].parameters?.[0].name).toBe("amount");
  });

  it("validates live on-chain state on POST /api/actions/bet/:id and builds unsigned v0 join_bet tx <= 1232 bytes", async () => {
    const env = makeWorkerEnv();
    const blockhash = {
      blockhash: "11111111111111111111111111111111" as Blockhash,
      lastValidBlockHeight: 100n,
    };

    const duelBet = makeOnChainBet({
      refereeCount: 1,
      referees: [REFEREE, ZERO_ADDR, ZERO_ADDR],
    });

    const post = (qs: string, account: string, overrides?: Partial<BetAccountData>, exists = false, now = 1_999_999_500) =>
      handleBetAction(
        new Request(`https://app.hlotrade.xyz/api/actions/bet/7?${qs}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ account }),
        }),
        "7",
        env,
        {
          nowSec: () => now,
          fetchBetOnChain: async () => ({ ...duelBet, ...overrides }),
          checkPositionExists: async () => exists,
          fetchLatestBlockhash: async () => blockhash,
        },
      );

    // Reject closed bet
    expect((await post("side=no&amount=25", FRIEND, { status: STATUS_SETTLED })).status).toBe(400);
    // Reject past lockTime
    expect((await post("side=no&amount=25", FRIEND, {}, false, 2_000_000_001)).status).toBe(400);
    // Reject referee trying to join
    expect((await post("side=no&amount=25", REFEREE)).status).toBe(400);
    // Reject duel creator trying to join own bet
    expect((await post("side=no&amount=25", CREATOR)).status).toBe(400);
    // Reject wrong side on 1-on-1 duel
    expect((await post("side=yes&amount=25", FRIEND)).status).toBe(400);
    // Reject mismatched stake on 1-on-1 duel
    expect((await post("side=no&amount=10", FRIEND)).status).toBe(400);
    // Reject duplicate position
    expect((await post("side=no&amount=25", FRIEND, {}, true)).status).toBe(400);

    // Valid POST builds unsigned v0 [ComputeBudget, join_bet] tx cleanly within 1232 bytes
    const okRes = await post("side=no&amount=25", FRIEND);
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { type: string; transaction: string; message: string };
    expect(body.type).toBe("transaction");
    expect(body.message).toContain("SOL above $160");
    const wire = decodeBase64Bytes(body.transaction);
    expect(wire.length).toBeGreaterThan(100);
    expect(wire.length).toBeLessThanOrEqual(SOLANA_MAX_TX_BYTES);
    // Unsigned: signature count is 1 and all 64 signature bytes are zero
    expect(wire[0]).toBe(1);
    expect(wire.slice(1, 65).every((b) => b === 0)).toBe(true);
  });

  it("injects escaped dynamic Open Graph & Twitter Card tags on GET /bet/:id", async () => {
    const bet: WorkerBetSummary = {
      betId: 7n,
      title: 'Will "SOL" <pass> $160?',
      format: "duel",
      mode: "price",
      status: "open",
      creator: CREATOR,
      creatorSide: "yes",
      duelStake: 25_000_000n,
      yesTotal: 25_000_000n,
      noTotal: 0n,
      yesCount: 1,
      noCount: 0,
      lockTime: 2_000_000_000,
      expiryTime: 2_000_003_600,
      marketSymbol: "SOL",
      targetPrice1e6: 160_000_000n,
      comparator: "gte",
      winningSide: "none",
      referees: [],
    };
    const html = `<!doctype html><html><head><title>HLO</title><meta property="og:title" content="Old" /></head><body></body></html>`;
    const injected = injectBetOgMeta(html, bet, "https://app.hlotrade.xyz", "devnet");
    expect(injected).toContain('content="https://app.hlotrade.xyz/predict/7"');
    expect(injected).toContain('property="og:image" content="https://app.hlotrade.xyz/rewards/devnet/bets/7.png?v=open-25000000-0"');
    expect(injected).toContain('name="twitter:image" content="https://app.hlotrade.xyz/rewards/devnet/bets/7.png?v=open-25000000-0"');
    expect(injected).toContain('property="og:image:width" content="1200"');
    expect(injected).toContain('property="og:image:height" content="630"');
    expect(injected).toContain("&quot;SOL&quot; &lt;pass&gt;");
    expect(injected).toContain('name="twitter:card" content="summary_large_image"');

    // End-to-end through worker `handle()` for both GET /predict/7 and fallback GET /bet/7 + PNG serving + HTML no-cache
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const env = makeWorkerEnv({
      "devnet/bets/7.json": JSON.stringify({
        ...bet,
        betId: "7",
        duelStake: "25000000",
        yesTotal: "25000000",
        noTotal: "0",
        targetPrice1e6: "160000000",
      }),
      "devnet/bets/7.png": fakePng,
    });
    const res = await handle(new Request("https://app.hlotrade.xyz/predict/7"), env, { country: "JP" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const out = await res.text();
    expect(out).toContain("og:title");
    expect(out).toContain("Predict $25:");
    expect(out).toContain("rewards/devnet/bets/7.png?v=open-25000000-0");

    const fallbackRes = await handle(new Request("https://app.hlotrade.xyz/bet/7"), env, { country: "JP" });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("cache-control")).toBe("no-cache");
    const fallbackOut = await fallbackRes.text();
    expect(fallbackOut).toContain("Predict $25:");
    expect(fallbackOut).toContain("rewards/devnet/bets/7.png?v=open-25000000-0");

    // Root HTML serves Cache-Control: no-cache
    const rootRes = await handle(new Request("https://app.hlotrade.xyz/"), env, { country: "JP" });
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("cache-control")).toBe("no-cache");

    // Per-prediction PNG card serves from R2 with image/png
    const pngRes = await handle(new Request("https://app.hlotrade.xyz/rewards/devnet/bets/7.png"), env, { country: "JP" });
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    expect(pngRes.headers.get("cache-control")).toContain("max-age=300");
  });
});

describe("Friend-and-Family CreateBetModal & BetDetailScreen UI", () => {
  it("walks through the 3-step CreateBetModal wizard in plain English for Live Price & With Friends", () => {
    render(
      <ConfigProvider value={DEVNET_CFG}>
        <SessionProvider>
          <CreateBetModal onClose={() => undefined} onCreated={() => undefined} />
        </SessionProvider>
      </ConfigProvider>,
    );

    expect(screen.getByText("Predict a Live Price")).toBeTruthy();
    expect(screen.getByText("Predict Anything With Friends")).toBeTruthy();

    // Switch to With Friends, pick an idea chip, and verify validation catches missing referee
    fireEvent.click(screen.getByText("Predict Anything With Friends"));
    fireEvent.click(screen.getByRole("button", { name: "Lakers win tonight" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/valid Solana wallet address for Referee #1/i)).toBeTruthy();

    // Switch back to Live Price, advance to Step 2 and Step 3 Review
    fireEvent.click(screen.getByText("Predict a Live Price"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("1-on-1 Matchup")).toBeTruthy();
    expect(screen.getByText("Group Pool")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "$25" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/You're backing YES with \$25/i)).toBeTruthy();
    expect(screen.getByText(/Unmatched predictions refund 99%/i)).toBeTruthy();
    expect(screen.getByText(/If your call misses, you still mine HLO/i)).toBeTruthy();
  });

  it("renders BetDetailScreen friend landing page with matchup, 4-step tracker, and collapsed On-Chain Proof drawer", () => {
    render(
      <ConfigProvider value={DEVNET_CFG}>
        <SessionProvider>
          <BetDetailScreen betId={7n} onBack={() => undefined} />
        </SessionProvider>
      </ConfigProvider>,
    );

    expect(screen.getByRole("heading", { name: "SOL above $160" })).toBeTruthy();
    expect(screen.getByText(/waiting for a friend to back/i)).toBeTruthy();
    expect(screen.getByText("Waiting for Friend")).toBeTruthy();
    expect(screen.getByText("Locked In")).toBeTruthy();
    expect(screen.getByText("Checking Result")).toBeTruthy();
    expect(screen.getByText("Paid Out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send Link to Friend" })).toBeTruthy();
    expect(screen.getByText("On-Chain Proof & Details")).toBeTruthy();

    // Settled & paid-out prediction marks Step 4 ("Paid Out") completed (stage === 4 -> checkmark)
    const settledPaid = {
      ...MOCK_BET_DETAIL,
      status: "settled" as const,
      statusCode: 4,
      winningSide: "yes" as const,
      feeCollected: 400_000n,
      payoutPool: 19_600_000n,
      totalPaidOut: 19_600_000n,
      losersEarnHlo: true,
      settledPriceTs: 0,
      disputedAt: 0,
      settledAt: 1_796_348_567,
      positions: [
        { user: CREATOR, side: "yes" as const, amount: 10_000_000n, claimed: true },
        { user: FRIEND, side: "no" as const, amount: 10_000_000n, claimed: false },
      ],
    };
    expect(currentStage(settledPaid, 1_796_348_600, { canWithdrawPayout: false, viewerClaimed: true })).toBe(4);
    expect(
      currentStage({ ...settledPaid, totalPaidOut: 0n, positions: [{ user: CREATOR, side: "yes" as const, amount: 10_000_000n, claimed: false }] }, 1_796_348_600, {
        canWithdrawPayout: true,
        viewerClaimed: false,
      }),
    ).toBe(3);
  });
});
