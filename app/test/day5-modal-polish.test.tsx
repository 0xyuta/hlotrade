// @vitest-environment jsdom
import { address } from "@solana/kit";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeLockAndExpiry,
  formatLocalSettlementPreview,
  parseDatetimeLocalToUnixSec,
  toDatetimeLocalValue,
  validateCustomExpiry,
} from "../src/bets/timePicker";
import { ConfigProvider } from "../src/config/context";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import { validateConfig } from "../src/config/validate";
import * as betsProgram from "../src/solana/betsProgram";
import { CreateBetModal } from "../src/ui/bets/CreateBetModal";

const DEVNET_CFG = (() => {
  const res = validateConfig(devnetJson);
  if (res.kind !== "ok") throw new Error(res.kind);
  return res.config;
})();

const MOCK_USER = "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib";
const mockSendIxs = vi.fn(async () => "5xMockSig1111111111111111111111111111111111111111111111111111111");

vi.mock("../src/wallet/session", () => ({
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
  useSession: () => ({
    session: { kind: "wallet", address: MOCK_USER, walletName: "Solflare", signer: {} },
    wallets: [],
    connecting: false,
    connect: async () => undefined,
    disconnect: () => undefined,
    sendIxs: mockSendIxs,
  }),
}));

vi.mock("../src/phoenix/PhoenixProvider", () => {
  // Deliberately pass alphabetical markets first so we verify popular pinning puts SOL/BTC/NVDA ahead of AAVE/ADA
  const markets = [
    { symbol: "AAVE", name: "Aave", category: "crypto" as const, logoUri: null, status: "active", markPx: 180, indexPx: 180, prevDayPx: 175, fundingHourly: 0, openInterestUsd: 1_000_000, dayVolumeUsd: 2_000_000, maxLeverage: 10, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "ADA", name: "Cardano", category: "crypto" as const, logoUri: null, status: "active", markPx: 0.9, indexPx: 0.9, prevDayPx: 0.88, fundingHourly: 0, openInterestUsd: 1_000_000, dayVolumeUsd: 2_000_000, maxLeverage: 10, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "NVDA", name: "Nvidia", category: "equities" as const, logoUri: null, status: "active", markPx: 152, indexPx: 152, prevDayPx: 150, fundingHourly: 0, openInterestUsd: 5_000_000, dayVolumeUsd: 20_000_000, maxLeverage: 10, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "BTC", name: "Bitcoin", category: "crypto" as const, logoUri: null, status: "active", markPx: 96000, indexPx: 96000, prevDayPx: 95000, fundingHourly: 0, openInterestUsd: 50_000_000, dayVolumeUsd: 200_000_000, maxLeverage: 20, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
    { symbol: "SOL", name: "Solana", category: "crypto" as const, logoUri: null, status: "active", markPx: 145.5, indexPx: 145.4, prevDayPx: 140, fundingHourly: 0, openInterestUsd: 12_000_000, dayVolumeUsd: 80_000_000, maxLeverage: 20, baseLotsDecimals: 2, tickSize: 10, isolatedOnly: false },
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

vi.mock("../src/bets/useBets", async (orig) => {
  const actual = await orig<typeof import("../src/bets/useBets")>();
  return {
    ...actual,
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
  mockSendIxs.mockClear();
});

describe("Custom date & time picker math & validation (timePicker.ts)", () => {
  it("converts local datetime-local strings into exact Unix seconds and rejects past / too-soon timestamps", () => {
    const nowSec = Math.floor(new Date(2026, 11, 3, 12, 0, 0).getTime() / 1000);

    // Exact conversion for Dec 10, 2026 20:30 local time
    const targetStr = "2026-12-10T20:30";
    const expectedUnix = Math.floor(new Date(2026, 11, 10, 20, 30, 0).getTime() / 1000);
    expect(parseDatetimeLocalToUnixSec(targetStr)).toBe(expectedUnix);
    expect(toDatetimeLocalValue(expectedUnix)).toBe(targetStr);
    expect(formatLocalSettlementPreview(expectedUnix)).toMatch(/^Settles .* at .* \(local time\)$/);

    // Rejects past timestamps and timestamps <= now + 90s
    expect(validateCustomExpiry("2026-12-03T11:55", nowSec).ok).toBe(false);
    expect(validateCustomExpiry("2026-12-03T12:01", nowSec).ok).toBe(false);

    // Accepts valid future timestamp and computes valid lockTime <= expiryTime
    const valid = computeLockAndExpiry({
      timingMode: "custom",
      durationSecs: 300,
      customExpiryValue: targetStr,
      format: "duel",
      nowSec,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.expiryTime).toBe(BigInt(expectedUnix));
      expect(valid.lockTime).toBeGreaterThan(BigInt(nowSec));
      expect(valid.lockTime).toBeLessThanOrEqual(valid.expiryTime);
    }

    // Optional custom cutoff validation for friend predictions
    const badCutoff = computeLockAndExpiry({
      timingMode: "custom",
      durationSecs: 300,
      customExpiryValue: targetStr,
      customCutoffValue: "2026-12-11T00:00", // after expiry
      format: "duel",
      nowSec,
    });
    expect(badCutoff.ok).toBe(false);
  });
});

describe("CreateBetModal Day 5 polish (pinned markets, copy fix, Custom date & time -> create_bet)", () => {
  it("pins popular markets first with active SOL checkmark and fixes auto-settled copy", () => {
    render(
      <ConfigProvider value={DEVNET_CFG}>
        <CreateBetModal onClose={() => undefined} onCreated={() => undefined} />
      </ConfigProvider>,
    );

    expect(screen.getByText(/Auto-settled from live market prices\./i)).toBeTruthy();
    expect(screen.queryByText(/Auto-settled automatically/i)).toBeNull();

    const options = screen.getAllByRole("option");
    expect(options.map((el) => el.textContent)).toEqual([
      expect.stringContaining("SOL"),
      expect.stringContaining("BTC"),
      expect.stringContaining("NVDA"),
      expect.stringContaining("AAVE"),
      expect.stringContaining("ADA"),
    ]);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(options[0].textContent).toContain("✓");
  });

  it("rejects past custom timestamps and passes exact local custom expiryTime to buildCreateBetIx", async () => {
    vi.spyOn(betsProgram, "fetchBetsConfig").mockResolvedValue({
      authority: address(MOCK_USER),
      settler: address(MOCK_USER),
      feeRecipient: address(MOCK_USER),
      usdcMint: address(DEVNET_CFG.usdcMint),
      nextBetId: 42n,
      minStakeUsdc: 1_000_000n,
      paused: false,
      bump: 255,
    });
    const buildSpy = vi.spyOn(betsProgram, "buildCreateBetIx");

    render(
      <ConfigProvider value={DEVNET_CFG}>
        <CreateBetModal onClose={() => undefined} onCreated={() => undefined} />
      </ConfigProvider>,
    );

    // Toggle Custom date & time
    fireEvent.click(screen.getByRole("button", { name: /Custom date & time/i }));
    const dtInput = screen.getByLabelText(/End date & time/i) as HTMLInputElement;

    // 1. Entering a past timestamp must block advancing to Step 2
    fireEvent.change(dtInput, { target: { value: "2020-01-01T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getAllByText(/at least 2 minutes in the future/i).length).toBeGreaterThan(0);

    // 2. Enter a valid future local date/time (48 hours from now)
    const futureSec = Math.floor((Date.now() + 48 * 3_600 * 1000) / 60_000) * 60;
    const futureLocalStr = toDatetimeLocalValue(futureSec);
    const expectedUnix = parseDatetimeLocalToUnixSec(futureLocalStr)!;

    fireEvent.change(dtInput, { target: { value: futureLocalStr } });
    expect(screen.getByText(/\(local time\)/i)).toBeTruthy();

    // Advance Step 1 -> Step 2 -> Step 3 and submit
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: /Lock \$10 & Create Prediction/i }));

    await waitFor(() => {
      expect(buildSpy).toHaveBeenCalledTimes(1);
    });

    const passedArgs = buildSpy.mock.calls[0][0];
    expect(passedArgs.expiryTime).toBe(BigInt(expectedUnix));
    expect(passedArgs.lockTime).toBeLessThanOrEqual(passedArgs.expiryTime);
    expect(passedArgs.lockTime).toBeGreaterThan(BigInt(Math.floor(Date.now() / 1000)));
  });
});
