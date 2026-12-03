// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { address } from "@solana/kit";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BetView } from "../src/bets/useBets";
import { buildCardSpec, drawBetCard, estimateBetLoserHlo } from "../src/cards/renderCard";
import { ConfigProvider } from "../src/config/context";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import { validateConfig } from "../src/config/validate";
import { ExploreScreen } from "../src/ui/explore/ExploreScreen";
import { RewardsScreen } from "../src/ui/rewards/RewardsScreen";
import { AboutScreen } from "../src/ui/about/AboutScreen";
import { BUY_HLO_EVENT } from "../src/ui/TopBar";
import * as hloProgram from "../src/solana/hloProgram";
import { SessionProvider } from "../src/wallet/session";

const DEVNET_CFG = (() => {
  const res = validateConfig(devnetJson);
  if (res.kind !== "ok") throw new Error(res.kind);
  return res.config;
})();

const ALICE = "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib";
const BOB = "3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515";
const REF = "FDLjEkpLLMRQTzyFcyQ5BbW5dB5SC1A2Uwh9LPPrhSg2";

function makeBet(overrides: Partial<BetView> = {}): BetView {
  return {
    betId: 7n,
    pubkey: "Bet7777777777777777777777777777777777777777",
    escrowVault: "Esc7777777777777777777777777777777777777777",
    creator: ALICE,
    format: "duel",
    mode: "price",
    status: "open",
    statusCode: 0,
    title: "SOL above $160",
    marketSymbol: "SOL",
    targetPrice1e6: 160_000_000n,
    comparator: "gte",
    settledPrice1e6: 0n,
    settledPriceTs: 0,
    duelStake: 25_000_000n,
    lockTime: 2_000_000_000,
    expiryTime: 2_000_003_600,
    forfeitWindowSecs: 0,
    refereeTimeoutSecs: 0,
    referees: [],
    refereeVotes: [],
    yesTotal: 25_000_000n,
    noTotal: 0n,
    totalPot: 25_000_000n,
    yesCount: 1,
    noCount: 0,
    duelCounterparty: null,
    creatorSide: "yes",
    proposedOutcome: "none",
    proposer: null,
    proposerSide: "none",
    proposedAt: 0,
    disputedAt: 0,
    proofUrl: "",
    winningSide: "none",
    settledAt: 0,
    feeCollected: 0n,
    payoutPool: 0n,
    totalPaidOut: 0n,
    losersEarnHlo: false,
    positions: [{ user: ALICE, side: "yes", amount: 25_000_000n, claimed: false }],
    ...overrides,
  };
}

const SETTLED_DUEL = makeBet({
  status: "settled",
  statusCode: 4,
  duelCounterparty: BOB,
  yesTotal: 25_000_000n,
  noTotal: 25_000_000n,
  totalPot: 50_000_000n,
  yesCount: 1,
  noCount: 1,
  settledPrice1e6: 164_200_000n,
  settledAt: 1_796_250_000,
  winningSide: "yes",
  feeCollected: 1_000_000n, // 2% of $50 = $1.00
  payoutPool: 49_000_000n, // 98% of $50 = $49.00
  losersEarnHlo: true,
  positions: [
    { user: ALICE, side: "yes", amount: 25_000_000n, claimed: false },
    { user: BOB, side: "no", amount: 25_000_000n, claimed: false },
  ],
});

vi.mock("../src/bets/useBets", async (orig) => {
  const actual = await orig<typeof import("../src/bets/useBets")>();
  return {
    ...actual,
    useBetsFeed: () => ({
      bets: [
        SETTLED_DUEL,
        makeBet({ betId: 8n, title: "Lakers win tonight", format: "group", mode: "referee", referees: [REF] }),
      ],
      loading: false,
      error: null,
      reload: async () => undefined,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Shareable Challenge & Result PNG Cards (renderCard.ts)", () => {
  it("builds accurate Challenge specs for Live Price duels and Trusted Referee group pools", () => {
    const duelSpec = buildCardSpec({
      bet: makeBet(),
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
    });
    expect(duelSpec.kind).toBe("challenge");
    expect(duelSpec.pillText).toBe("OPEN · 1-ON-1 MATCHUP");
    expect(duelSpec.badgeText).toContain("Auto-Settled via Live Price · SOL");
    expect(duelSpec.potMetricValue).toContain("$25");
    expect(duelSpec.potMetricValue).toContain("$50 pot");
    expect(duelSpec.footerUrl).toBe("app.hlotrade.xyz/predict/7");

    const refSpec = buildCardSpec({
      bet: makeBet({
        betId: 9n,
        title: "Lakers win tonight",
        format: "group",
        mode: "referee",
        referees: [REF],
        yesTotal: 30_000_000n,
        noTotal: 10_000_000n,
        totalPot: 40_000_000n,
        yesCount: 2,
        noCount: 1,
      }),
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
    });
    expect(refSpec.kind).toBe("challenge");
    expect(refSpec.badgeText).toContain("Trusted Referee:");
    expect(refSpec.yesPct).toBe(75);
    expect(refSpec.footerUrl).toBe("app.hlotrade.xyz/predict/9");
  });

  it("builds contextual Result specs for Winner, Loser (Model A Smooth HLO), and Neutral spectators", () => {
    // Winner perspective (Alice staked $25, won $49 payout -> +$24.00 net)
    const winner = buildCardSpec({
      bet: SETTLED_DUEL,
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
      viewerAddress: ALICE,
      txSig: "5xK9abcdef1234567890abcdef1234567890abcdef1234567890abcd",
    });
    expect(winner.kind).toBe("result");
    expect(winner.perspective).toBe("winner");
    expect(winner.headline).toBe("Won +$24.00 on Solana");
    expect(winner.proofLine).toContain("Phoenix Price Snapshot: SOL $164.2");
    expect(winner.solscanShort).toContain("solscan.io/tx/");
    expect(winner.solscanShort).toContain("?cluster=devnet");

    // Loser perspective (Bob lost; $1 fee at $0.05/HLO => 0.50 * 1 / 0.05 = 10.00 HLO)
    expect(estimateBetLoserHlo(SETTLED_DUEL, 25_000_000n, 50_000n)).toBe(10_000_000_000n);
    const loser = buildCardSpec({
      bet: SETTLED_DUEL,
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
      viewerAddress: BOB,
    });
    expect(loser.perspective).toBe("loser");
    expect(loser.headline).toBe("Missed the call — mined 10.00 HLO + vault points");
    expect(loser.pillText).toBe("HLO REWARDS MINED");

    // Neutral / spectator perspective
    const neutral = buildCardSpec({
      bet: SETTLED_DUEL,
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
    });
    expect(neutral.perspective).toBe("neutral");
    expect(neutral.headline).toBe("Settled: YES Won ($50 pot)");
  });

  it("draws a 1200x675 Canvas card cleanly with wordmark, headline, and app.hlotrade.xyz footer", () => {
    const drawnText: string[] = [];
    const fakeGrad = { addColorStop: () => undefined };
    const fakeCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "left",
      createLinearGradient: () => fakeGrad,
      createRadialGradient: () => fakeGrad,
      fillRect: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      quadraticCurveTo: () => undefined,
      closePath: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      arc: () => undefined,
      ellipse: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      clip: () => undefined,
      measureText: (t: string) => ({ width: t.length * 10 }),
      fillText: (t: string) => drawnText.push(t),
    } as unknown as CanvasRenderingContext2D;

    const spec = buildCardSpec({
      bet: SETTLED_DUEL,
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
      viewerAddress: BOB,
    });
    expect(() => drawBetCard(fakeCtx, spec)).not.toThrow();
    expect(drawnText).toContain("HLO");
    expect(drawnText).toContain("app.hlotrade.xyz/predict/7");
    expect(drawnText.some((t) => t.includes("mined 10.00 HLO"))).toBe(true);
  });
});

describe("Day 4 Daylight & Simplified Rewards, Explore, and Chaptered About Screens", () => {
  it("renders simplified RewardsScreen with 2 compact top tiles, Vault details modal, trimmed YoursCard, and Staking (no ProtocolCard)", async () => {
    const latestJson = {
      v: 3,
      cluster: "devnet",
      hloProgramId: DEVNET_CFG.programId,
      betsProgramId: DEVNET_CFG.betsProgramId,
      epoch: 120,
      epochLaunchTime: 1796224200,
      epochSeconds: 300,
      refSlot: "528855897",
      root: "0x9e1736c43d19118e6ce4302118af337109491ecc52757dfb949bad6a7940b0c2",
      totalEntitled: "10000000000",
      epochFeesMicroUsdc: "1000000",
      effectivePriceMicroUsdc: "50000",
      eBound: "10000000000",
      vaultBound: "1000000000",
      toLosers: "10000000000",
      toVault: "1000000000",
      publishedAt: 1796260000,
      table: "epoch,user,weight",
      spotPriceMicroUsdc: "51000",
      vault: { amount: "1600000000", pointsTotal: "1000000000000000", odds: 60, lastPopEpoch: -1 },
      pops: [],
    };
    vi.spyOn(hloProgram, "fetchHloOnChainState").mockResolvedValue({
      initialized: true,
      configPda: address(REF),
      stakeVaultPda: address(REF),
      rewardVaultPda: address(REF),
      mintSupply: 10_000_000_000_000n,
      userClaimed: 0n,
      userStake: null,
      hloBalance: 0n,
      hloAtaExists: false,
      usdcBalance: 0n,
      usdcAtaExists: false,
      config: {
        authority: address(REF),
        poster: address(REF),
        treasury: address(REF),
        hloMint: address(DEVNET_CFG.hloMint),
        stakeVault: address(REF),
        rewardVault: address(REF),
        epochLaunchTime: 1796224200n,
        epochSeconds: 300n,
        eMax: 62_500_000_000n,
        pMinMicroUsdc: 50_000n,
        launchTime: 1796224200n,
        hasSettled: true,
        paused: false,
        latestEpoch: 120n,
        latestMinute: 120n,
        latestSlot: 528855897n,
        latestRoot: "0x9e1736c43d19118e6ce4302118af337109491ecc52757dfb949bad6a7940b0c2",
        latestTotalEntitled: 10_000_000_000n,
        cumulativeEmissionCap: 10_000_000_000n,
        totalClaimedGross: 0n,
        totalPaid: 0n,
        totalRefined: 0n,
        totalBurned: 0n,
        totalStaked: 0n,
        accPerShare: 0n,
        undrippedRewards: 0n,
        rewardBalance: 0n,
        lastDripTs: 1796260000n,
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = String(input);
      if (u.includes("latest.json")) {
        return new Response(JSON.stringify(latestJson), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null, null] } }), { status: 200 });
    });

    const buyEvents: Event[] = [];
    const onBuy = (e: Event) => buyEvents.push(e);
    window.addEventListener(BUY_HLO_EVENT, onBuy);
    try {
      render(
        <ConfigProvider value={DEVNET_CFG}>
          <SessionProvider>
            <RewardsScreen />
          </SessionProvider>
        </ConfigProvider>,
      );

      // Two compact top tiles: The Vault + Swap HLO
      const vaultTile = await screen.findByRole("button", { name: /The Vault/i });
      expect(vaultTile.textContent).toContain("1.60 HLO");
      expect(vaultTile.textContent).toContain("Details ›");

      const swapTile = screen.getByRole("button", { name: /Swap HLO/i });
      expect(swapTile.textContent).toContain("~$0.051");

      // Old top banner and ProtocolCard are gone from /rewards
      expect(screen.queryByText(/Win the pot, or mine HLO when your call misses\./i)).toBeNull();
      expect(screen.queryByText(/Protocol & buybacks/i)).toBeNull();

      // Trimmed Your HLO Rewards + Staking cards
      expect(screen.getByText("Your HLO Rewards")).toBeTruthy();
      expect(screen.getByText("Missed calls on settled predictions mine HLO.")).toBeTruthy();
      expect(screen.queryByText(/Already claimed \(gross\)/i)).toBeNull();
      expect(screen.queryByText(/Missed calls \/ vault \/ refining/i)).toBeNull();
      expect(screen.queryByText(/Settled missed-call fee weight/i)).toBeNull();
      expect(screen.getByText("Staking")).toBeTruthy();
      expect(screen.getByText("No lock")).toBeTruthy();

      // Clicking The Vault tile opens full Vault details modal
      fireEvent.click(vaultTile);
      expect(await screen.findByText(/1 in 60 active epochs/i)).toBeTruthy();
      expect(screen.getByText(/Active vault points since last pop/i)).toBeTruthy();
      expect(screen.getByText(/Recent vault pops/i)).toBeTruthy();

      // Clicking Swap HLO tile triggers the Swap popup event
      fireEvent.click(swapTile);
      expect(buyEvents).toHaveLength(1);
    } finally {
      window.removeEventListener(BUY_HLO_EVENT, onBuy);
    }
  });

  it("renders ExploreScreen with live stats bar, Recent Epochs, moved Protocol & buybacks, and settled predictions", async () => {
    const epoch120 = {
      v: 3,
      cluster: "devnet",
      hloProgramId: DEVNET_CFG.programId,
      betsProgramId: DEVNET_CFG.betsProgramId,
      epoch: 120,
      epochLaunchTime: 1796224200,
      epochSeconds: 300,
      refSlot: "528855897",
      root: "0x9e1736c43d19118e6ce4302118af337109491ecc52757dfb949bad6a7940b0c2",
      totalEntitled: "10000000000",
      epochFeesMicroUsdc: "1000000",
      effectivePriceMicroUsdc: "50000",
      eBound: "10000000000",
      vaultBound: "1000000000",
      toLosers: "10000000000",
      toVault: "1000000000",
      publishedAt: 1796260000,
      table: "epoch,user,weight",
      spotPriceMicroUsdc: "50000",
      vault: { amount: "1000000000", pointsTotal: "0", odds: 60, lastPopEpoch: -1 },
      pops: [],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = String(input);
      if (u.includes("latest.json") || u.includes("epochs/120.json")) {
        return new Response(JSON.stringify(epoch120), { status: 200 });
      }
      if (u.includes("epochs/") || u.includes("checkpoints/")) {
        return new Response("", { status: 404 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null, null] } }), { status: 200 });
    });

    const opened: bigint[] = [];
    render(
      <ConfigProvider value={DEVNET_CFG}>
        <ExploreScreen onOpenBet={(id) => opened.push(id)} />
      </ConfigProvider>,
    );

    expect(screen.getByText("Total Settled Volume")).toBeTruthy();
    expect(screen.getByText("Active Predictions")).toBeTruthy();
    expect(screen.getByText("Live HLO Price (P)")).toBeTruthy();
    expect(screen.getByText("Hourly HLO Pool Progress")).toBeTruthy();
    expect(screen.getByText(/6,250 × P for 62\.5 HLO cap/i)).toBeTruthy();
    expect(screen.getByText(/5-min Devnet demo clock/i)).toBeTruthy();
    expect(screen.getByText("Protocol & buybacks")).toBeTruthy();

    expect(await screen.findByText("Recent Epochs")).toBeTruthy();
    expect(await screen.findByText("Slot 528855897")).toBeTruthy();

    // Recent Settled Predictions links straight to /predict/7
    const betLink = screen.getByText("SOL above $160").closest("a");
    expect(betLink?.getAttribute("href")).toBe("/predict/7");
    fireEvent.click(betLink!);
    expect(opened).toEqual([7n]);
  });

  it("renders chaptered AboutScreen with all 5 chapters, interactive navigation, and Live On-Chain Counters", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null, null] } }), { status: 200 }),
    );

    render(
      <ConfigProvider value={DEVNET_CFG}>
        <AboutScreen />
      </ConfigProvider>,
    );

    // Chapter 1: Overview
    expect(screen.getByText(/Predict anything with friends\. Win the pot, or mine HLO\./i)).toBeTruthy();
    expect(screen.getByText("Live On-Chain Counters")).toBeTruthy();

    // Chapter 2: Predictions
    fireEvent.click(screen.getByRole("button", { name: /02.*Predictions/i }));
    expect(screen.getByText(/1-on-1 matchups, group pools, and trustless settlement/i)).toBeTruthy();
    expect(screen.getByText(/1% Unmatched Refunds/i)).toBeTruthy();

    // Chapter 3: Mining HLO
    fireEvent.click(screen.getByRole("button", { name: /03.*Mining HLO/i }));
    expect(screen.getByText(/Only missed calls mine HLO/i)).toBeTruthy();
    expect(screen.getAllByText(/62\.5 HLO\/hr/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/90% Instant \/ 10% Refining Claims/i)).toBeTruthy();

    // Chapter 4: The Vault
    fireEvent.click(screen.getByRole("button", { name: /04.*The Vault/i }));
    expect(screen.getByText(/Accumulating rewards that pop on-chain/i)).toBeTruthy();
    expect(screen.getByText(/How the Vault Pops/i)).toBeTruthy();

    // Chapter 5: Buybacks & Staking (includes Live On-Chain Counters & Solscan links)
    fireEvent.click(screen.getByRole("button", { name: /05.*Buybacks & Staking/i }));
    expect(screen.getByText(/Hourly buyback burns and no-lock staking/i)).toBeTruthy();
    expect(screen.getByText("Live On-Chain Counters")).toBeTruthy();
    expect(screen.getByText(/On-Chain Accounts & Solscan Links/i)).toBeTruthy();
  });

  it("enforces zero banned words and zero stale per-minute/Flight wording across active UI screens", () => {
    const root = resolve(process.cwd(), "src");
    const dirs = [
      "cards",
      "ui/about",
      "ui/bets",
      "ui/rewards",
      "ui/explore",
      "ui/tokenomics",
      "ui/swap",
    ];
    for (const d of dirs) {
      const fullDir = join(root, d);
      for (const file of readdirSync(fullDir)) {
        if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
        const text = readFileSync(join(fullDir, file), "utf8");
        expect(text, `${d}/${file} banned word`).not.toMatch(/jackpot|lottery|prize|motherlode|win the vault/i);
        expect(text, `${d}/${file} stale perp copy`).not.toMatch(/active minute|per minute|phoenix flight|builder usdc|sol\.hlotrade\.xyz/i);
      }
    }
  });
});
