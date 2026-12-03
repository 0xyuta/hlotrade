import { describe, expect, it } from "vitest";
import type { BetPublicView } from "../src/checkpoint-files.js";
import {
  buildBetOgSvg,
  OG_CARD_HEIGHT,
  OG_CARD_WIDTH,
  renderBetOgPng,
  renderBlinkIconPng,
  renderDefaultOgPng,
} from "../src/og-card.js";

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
  expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function makeView(overrides: Partial<BetPublicView> = {}): BetPublicView {
  return {
    v: 1,
    cluster: "devnet",
    betsProgramId: "BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK",
    betId: "5",
    pubkey: "Bet5555555555555555555555555555555555555555",
    escrowVault: "Esc5555555555555555555555555555555555555555",
    creator: "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib",
    format: "duel",
    mode: "price",
    status: "open",
    title: "SOL above $180 by Friday?",
    marketSymbol: "SOL",
    targetPrice1e6: "180000000",
    comparator: "gte",
    settledPrice1e6: "0",
    settledPriceTs: 0,
    duelStake: "25000000",
    lockTime: 1_797_400_000,
    expiryTime: 1_797_450_000,
    forfeitWindowSecs: 0,
    refereeTimeoutSecs: 0,
    referees: [],
    refereeVotes: [],
    yesTotal: "25000000",
    noTotal: "0",
    totalPot: "25000000",
    yesCount: 1,
    noCount: 0,
    duelCounterparty: null,
    creatorSide: "yes",
    proposedOutcome: "none",
    proposer: null,
    proposedAt: 0,
    disputedAt: 0,
    proofUrl: "",
    winningSide: "none",
    settledAt: 0,
    settledEpoch: null,
    feeCollected: "0",
    payoutPool: "0",
    totalPaidOut: "0",
    losersEarnHlo: false,
    positions: [],
    updatedAt: 1_796_260_000,
    ...overrides,
  };
}

describe("Server-side 1200x630 PNG OG Card Generator (og-card.ts)", () => {
  it("embeds the canonical HLO project logo geometry and escapes XML entities safely", () => {
    const svg = buildBetOgSvg(
      makeView({
        title: 'Will "SOL" & ETH > $180?',
        mode: "referee",
        format: "group",
        referees: ["FDLjEkpLLMRQTzyFcyQ5BbW5dB5SC1A2Uwh9LPPrhSg2"],
      }),
    );
    // Exact canonical HLO logo geometry (dark badge + masked diagonal bar + tilted halo)
    expect(svg).toContain('stop-color="#061716"');
    expect(svg).toContain('x1="162.7" y1="405.3" x2="349.3" y2="106.7"');
    expect(svg).toContain('transform="rotate(-14 256 256)"');
    expect(svg).toContain("&quot;SOL&quot; &amp; ETH &gt; $180?");
    expect(svg).toContain("Trusted Referee: FDLj…hSg2");
    expect(svg).toContain("app.hlotrade.xyz/predict/5");
  });

  it("rasterizes crisp 1200x630 PNG cards for Open, Settled, and Refunded predictions", () => {
    const openPng = renderBetOgPng(makeView());
    expect(pngDimensions(openPng)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
    expect(openPng.byteLength).toBeGreaterThan(15_000);

    const settledPng = renderBetOgPng(
      makeView({
        status: "settled",
        winningSide: "yes",
        yesTotal: "25000000",
        noTotal: "25000000",
        totalPot: "50000000",
        yesCount: 1,
        noCount: 1,
        settledPrice1e6: "184500000",
      }),
    );
    expect(pngDimensions(settledPng)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });

    const refundedPng = renderBetOgPng(makeView({ status: "refunded" }));
    expect(pngDimensions(refundedPng)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
  });

  it("rasterizes canonical 512x512 Blink icon and 1200x630 default OG fallback PNGs", () => {
    expect(pngDimensions(renderBlinkIconPng())).toEqual({ width: 512, height: 512 });
    expect(pngDimensions(renderDefaultOgPng())).toEqual({ width: 1200, height: 630 });
  });
});
