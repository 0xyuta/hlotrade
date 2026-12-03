// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import { validateConfig } from "../src/config/validate";
import { App } from "../src/App";

vi.mock("../src/phoenix/PhoenixProvider", async (orig) => {
  const actual = await orig<typeof import("../src/phoenix/PhoenixProvider")>();
  const mockMarkets = [
    { symbol: "SOL", name: "Solana", category: "crypto" as const, logoUri: "https://phoenixcdn.trade/logos/SOL/test.svg", status: "active", markPx: 145.5, indexPx: 145.4, prevDayPx: 140, fundingHourly: 0.0001, openInterestUsd: 12_000_000, dayVolumeUsd: 80_000_000, maxLeverage: 20, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "NVDA", name: "Nvidia", category: "equities" as const, logoUri: null, status: "active", markPx: 135, indexPx: 135, prevDayPx: 132, fundingHourly: 0, openInterestUsd: 5_000_000, dayVolumeUsd: 20_000_000, maxLeverage: 10, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "GOLD", name: "Gold", category: "commodities" as const, logoUri: null, status: "active", markPx: 2650, indexPx: 2650, prevDayPx: 2640, fundingHourly: 0, openInterestUsd: 3_000_000, dayVolumeUsd: 9_000_000, maxLeverage: 20, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "EURUSD", name: "Euro / USD", category: "fx" as const, logoUri: null, status: "active", markPx: 1.08, indexPx: 1.08, prevDayPx: 1.07, fundingHourly: 0, openInterestUsd: 2_000_000, dayVolumeUsd: 5_000_000, maxLeverage: 50, baseLotsDecimals: 0, tickSize: 1, isolatedOnly: false },
    { symbol: "SPCX", name: "SpaceX", category: "pre-ipo" as const, logoUri: null, status: "active", markPx: 210, indexPx: 210, prevDayPx: 205, fundingHourly: 0, openInterestUsd: 1_000_000, dayVolumeUsd: 3_000_000, maxLeverage: 5, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: true },
  ];
  return {
    ...actual,
    PhoenixProvider: ({ children }: { children: React.ReactNode }) => children,
    usePhoenix: () => ({
      client: {} as never,
      markets: mockMarkets,
      ready: true,
      error: null,
      market: (sym: string) => mockMarkets.find((m) => m.symbol === sym) ?? null,
      price: (sym: string) => mockMarkets.find((m) => m.symbol === sym)?.markPx ?? null,
    }),
  };
});

vi.mock("../src/bets/useBets", async (orig) => {
  const actual = await orig<typeof import("../src/bets/useBets")>();
  const sampleBets = [
    {
      betId: 1n,
      pubkey: "Bet1111111111111111111111111111111111111111",
      escrowVault: "Esc1111111111111111111111111111111111111111",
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
    },
    {
      betId: 2n,
      pubkey: "Bet2222222222222222222222222222222222222222",
      escrowVault: "Esc2222222222222222222222222222222222222222",
      title: "Lakers win tonight",
      format: "group" as const,
      mode: "referee" as const,
      status: "open" as const,
      creator: "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib",
      creatorSide: "yes" as const,
      duelStake: 10_000_000n,
      duelCounterparty: null,
      yesTotal: 30_000_000n,
      noTotal: 20_000_000n,
      totalPot: 50_000_000n,
      yesCount: 2,
      noCount: 1,
      lockTime: Math.floor(Date.now() / 1000) + 3600,
      expiryTime: Math.floor(Date.now() / 1000) + 7200,
      marketSymbol: "",
      targetPrice1e6: 0n,
      comparator: "gte" as const,
      settledPrice1e6: 0n,
      winningSide: "none" as const,
      referees: ["3NgwrUGeyB2YHXZMAFezUS6A3jdQwBZLAtorYaozM515"],
      refereeVotes: ["none" as const],
      proposedOutcome: "none" as const,
      proposer: null,
      proposerSide: "none" as const,
      proposedAt: 0,
      forfeitWindowSecs: 3600,
      refereeTimeoutSecs: 7200,
      proofUrl: "",
      positions: [],
    },
  ];
  return {
    ...actual,
    useBetsFeed: () => ({ bets: sampleBets, loading: false, error: null, reload: async () => undefined }),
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

function mockViewport(narrow: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: narrow && query.includes("860px"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

const validated = validateConfig(devnetJson);
if (validated.kind !== "ok") throw new Error("invalid devnet.json");
const cfg = validated.config;

describe("Desktop & mobile consumer Bets layouts", () => {
  it("renders focused desktop navigation, hero, and bet feed without old Perps Trade tab", () => {
    mockViewport(false);
    render(<App config={cfg} />);

    // Focused 4-tab desktop navigation + Devnet actions
    expect(screen.getByRole("button", { name: "Predict" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rewards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Explore" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "About" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tokenomics" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Trade" })).toBeNull();
    expect(screen.getByRole("button", { name: "Swap HLO" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Free Play $" })).toBeTruthy();
    expect(screen.getByText("Devnet Demo")).toBeTruthy();

    // Friend-and-family hero + live prediction cards
    expect(screen.getByText(/Predict anything with friends\. Win the pot, or mine HLO\./i)).toBeTruthy();
    expect(screen.getByText("SOL above $160")).toBeTruthy();
    expect(screen.getByText("Lakers win tonight")).toBeTruthy();
    expect(screen.getByText(/not affiliated with any exchange/i)).toBeTruthy();

    // Filter pills work cleanly
    fireEvent.click(screen.getByRole("tab", { name: "With Friends" }));
    expect(screen.getByText("Lakers win tonight")).toBeTruthy();
    expect(screen.queryByText("SOL above $160")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Live Prices" }));
    expect(screen.getByText("SOL above $160")).toBeTruthy();
    expect(screen.queryByText("Lakers win tonight")).toBeNull();
  });

  it("renders mobile layout with BottomNav (Predict, + New, My Calls, Rewards, More)", () => {
    mockViewport(true);
    render(<App config={cfg} />);

    expect(screen.getByRole("button", { name: "Predict" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ New" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "My Calls" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rewards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
  });

  it("maps both /about and legacy /tokenomics routes to the About guide", async () => {
    mockViewport(false);
    window.history.replaceState({}, "", "/tokenomics");
    render(<App config={cfg} />);
    expect(await screen.findByText(/Predict anything with friends\. Win the pot, or mine HLO\./i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /05.*Buybacks & Staking/i })).toBeTruthy();
  });
});
