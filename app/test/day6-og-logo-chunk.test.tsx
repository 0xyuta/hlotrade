// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BetView } from "../src/bets/useBets";
import { buildCardSpec, drawBetCard, HALO_LOGO_SVG } from "../src/cards/renderCard";
import { ShareCardPanel } from "../src/ui/bets/ShareCardPanel";
import * as chunkReload from "../src/ui/chunkReload";
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_KEY,
  installVitePreloadErrorHandler,
  isChunkLoadError,
  tryGuardedChunkReload,
} from "../src/ui/chunkReload";
import { ErrorBoundary } from "../src/ui/ErrorBoundary";

function makeBet(): BetView {
  return {
    betId: 5n,
    pubkey: "Bet5555555555555555555555555555555555555555",
    escrowVault: "Esc5555555555555555555555555555555555555555",
    creator: "82miBhLkQhx7UCZeGTUa6japTF4Vji6UF7Xz81MJYxib",
    format: "duel",
    mode: "price",
    status: "open",
    statusCode: 0,
    title: "SOL above $180?",
    marketSymbol: "SOL",
    targetPrice1e6: 180_000_000n,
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
    positions: [],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe("Canonical HLO Logo on Share Card & Share on X UX", () => {
  it("embeds canonical halo.svg geometry and draws the logo via drawImage (zero fake oval ellipse)", () => {
    expect(HALO_LOGO_SVG).toContain('stop-color="#061716"');
    expect(HALO_LOGO_SVG).toContain('x1="162.7" y1="405.3" x2="349.3" y2="106.7"');
    expect(HALO_LOGO_SVG).toContain('transform="rotate(-14 256 256)"');

    const drawImage = vi.fn();
    const ellipse = vi.fn();
    const fakeGrad = { addColorStop: () => undefined };
    const fakeCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "left",
      imageSmoothingEnabled: false,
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
      ellipse,
      drawImage,
      save: () => undefined,
      restore: () => undefined,
      clip: () => undefined,
      measureText: (t: string) => ({ width: t.length * 10 }),
      fillText: () => undefined,
    } as unknown as CanvasRenderingContext2D;

    const fakeLogo = { complete: true, naturalWidth: 512 } as HTMLImageElement;
    const spec = buildCardSpec({
      bet: makeBet(),
      appOrigin: "https://app.hlotrade.xyz",
      cluster: "devnet",
    });
    drawBetCard(fakeCtx, spec, fakeLogo);
    expect(drawImage).toHaveBeenCalledWith(fakeLogo, 64, 68, 48, 48);
    expect(ellipse).not.toHaveBeenCalled();
  });

  it("Share on X points to x.com/intent/post, copies card in background, and shows helper toast", async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { write },
      configurable: true,
    });
    (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    };

    const fakeGrad = { addColorStop: () => undefined };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "left",
      imageSmoothingEnabled: false,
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
      drawImage: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      clip: () => undefined,
      measureText: (t: string) => ({ width: t.length * 10 }),
      fillText: () => undefined,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["png"], { type: "image/png" }));
    });
    // Prevent jsdom Image from hanging 1.5s
    const origImage = globalThis.Image;
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        complete = true;
        naturalWidth = 512;
        set src(_v: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );

    try {
      render(
        <ShareCardPanel
          input={{ bet: makeBet(), appOrigin: "https://app.hlotrade.xyz", cluster: "devnet" }}
        />,
      );
      const link = screen.getByRole("link", { name: "Share on X" });
      expect(link.getAttribute("href")).toContain("https://x.com/intent/post?text=");

      fireEvent.click(link);
      await waitFor(() => {
        expect(
          screen.getByText(/Card copied! Press Cmd\+V in X to attach it, or hit Post for the live preview card\./i),
        ).toBeTruthy();
      });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal("Image", origImage);
    }
  });
});

describe("Stale Vite Chunk Reload Guard (chunkReload.ts & ErrorBoundary)", () => {
  it("recognizes stale dynamic import / ChunkLoadError messages", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://app.hlotrade.xyz/assets/Rewards-abc.js"))).toBe(true);
    const chunkErr = new Error("Loading chunk 42 failed");
    chunkErr.name = "ChunkLoadError";
    expect(isChunkLoadError(chunkErr)).toBe(true);
    expect(isChunkLoadError(new Error("Normal application error"))).toBe(false);
  });

  it("performs a single guarded reload per cooldown window and prevents infinite loops", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const reload = vi.fn();

    expect(tryGuardedChunkReload({ storage, nowMs: 100_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(store.get(CHUNK_RELOAD_KEY)).toBe("100000");

    // Second failure 5s later must NOT loop
    expect(tryGuardedChunkReload({ storage, nowMs: 105_000, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires, a fresh reload is allowed
    expect(tryGuardedChunkReload({ storage, nowMs: 100_000 + CHUNK_RELOAD_COOLDOWN_MS + 1, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("intercepts window vite:preloadError and triggers guarded reload", () => {
    const reload = vi.fn();
    const cleanupListener = installVitePreloadErrorHandler(window, {
      storage: window.sessionStorage,
      nowMs: 500_000,
      reload,
    });
    try {
      const ev = new Event("vite:preloadError", { cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      cleanupListener();
    }
  });

  it("ErrorBoundary catches stale chunk errors and triggers guarded reload", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reloadSpy = vi.spyOn(chunkReload, "tryGuardedChunkReload").mockReturnValue(true);
    const Boom = (): never => {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/Explore-old.js");
    };

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
