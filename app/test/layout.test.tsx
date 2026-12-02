// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import mainnetJson from "../src/config/mainnet.json" with { type: "json" };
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

vi.mock("../src/phoenix/AccountProvider", () => ({
  AccountProvider: ({ children }: { children: React.ReactNode }) => children,
  useAccount: () => ({
    status: "disconnected",
    phoenixUsdc: 0,
    walletUsdc: 0,
    walletSol: 0,
    positions: [],
    openOrders: [],
    fills: [],
    onboarding: false,
    error: null,
    refresh: () => undefined,
    onboard: async () => ({ ok: true, text: "ok" }),
  }),
}));

vi.mock("../src/ui/trade/Chart", () => ({
  Chart: ({ coin }: { coin: string }) => <div data-testid="chart">Chart {coin}</div>,
}));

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

afterEach(() => cleanup());

const validated = validateConfig(mainnetJson);
if (validated.kind !== "ok") throw new Error("invalid mainnet.json");
const cfg = validated.config;

describe("Desktop & mobile layouts", () => {
  it("renders desktop layout with tabs, MarketPicker, clean OrderForm, and AccountTabs", () => {
    mockViewport(false);
    render(<App config={cfg} />);
    expect(screen.getByRole("button", { name: "Trade" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rewards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Buy HLO" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.getByText("SOL-PERP")).toBeTruthy();
    expect(screen.getByText(/Positions \(0\)/)).toBeTruthy();
    expect(screen.queryByText(/Post-Only/i)).toBeNull();
    expect(screen.queryByText(/builder fee/i)).toBeNull();
    expect(screen.getByText(/not affiliated with any exchange/i)).toBeTruthy();
  });

  it("renders mobile layout with BottomNav, MarketList, and all 5 Phoenix market categories", () => {
    mockViewport(true);
    render(<App config={cfg} />);
    expect(screen.getByRole("heading", { name: "Markets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Markets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Positions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();

    // Filter by Pre-IPO category
    fireEvent.click(screen.getByRole("tab", { name: "Pre-IPO" }));
    expect(screen.getByText("SPCX")).toBeTruthy();
    expect(screen.queryByText("EURUSD")).toBeNull();

    // Filter by FX category
    fireEvent.click(screen.getByRole("tab", { name: "FX" }));
    expect(screen.getByText("EURUSD")).toBeTruthy();
    expect(screen.queryByText("SPCX")).toBeNull();
  });
});
