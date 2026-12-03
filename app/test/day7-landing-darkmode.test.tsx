// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigProvider } from "../src/config/context";
import devnetJson from "../src/config/devnet.json" with { type: "json" };
import { validateConfig } from "../src/config/validate";
import { applyTheme, initTheme, THEME_STORAGE_KEY } from "../src/ui/theme";
import { TopBar } from "../src/ui/TopBar";
import { SessionProvider } from "../src/wallet/session";
import type { Env } from "../worker/env";
import { handle } from "../worker/index";

const DEVNET_CFG = (() => {
  const res = validateConfig(devnetJson);
  if (res.kind !== "ok") throw new Error(res.kind);
  return res.config;
})();

function makeWorkerEnv(): Env {
  return {
    HLO_NETWORK: "devnet",
    PUBLIC_ORIGIN: "https://app.hlotrade.xyz",
    DEVNET_BETS_PROGRAM_ID: DEVNET_CFG.betsProgramId,
    DEVNET_USDC_MINT: DEVNET_CFG.usdcMint,
    ASSETS: {
      fetch: async (req: Request) => {
        const u = new URL(req.url);
        if (u.pathname === "/halo.svg") {
          return new Response("<svg></svg>", { status: 200, headers: { "content-type": "image/svg+xml" } });
        }
        return new Response(
          `<!doctype html><html><head><title>HLO App</title></head><body><div id="root"></div></body></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      },
    },
    REGISTRY: {
      head: async () => null,
      get: async () => null,
      put: async () => ({}),
    },
  };
}

const memStore = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memStore.size;
  },
  clear: () => memStore.clear(),
  getItem: (k: string) => memStore.get(k) ?? null,
  key: (i: number) => [...memStore.keys()][i] ?? null,
  removeItem: (k: string) => {
    memStore.delete(k);
  },
  setItem: (k: string, v: string) => {
    memStore.set(k, v);
  },
};
Object.defineProperty(window, "localStorage", { value: mockLocalStorage, configurable: true });

afterEach(() => {
  cleanup();
  memStore.clear();
  delete document.documentElement.dataset.theme;
  applyTheme("light");
  memStore.clear();
});

describe("Root Intro Landing Page (hlotrade.xyz) vs App Host (app.hlotrade.xyz)", () => {
  it("serves ultra-minimal dark intro HTML on hlotrade.xyz linking directly to app.hlotrade.xyz", async () => {
    const env = makeWorkerEnv();
    const res = await handle(new Request("https://hlotrade.xyz/"), env, { country: "JP" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");

    const html = await res.text();
    expect(html).toContain("#06090C");
    expect(html).toContain("Predict anything");
    expect(html).toContain("with friends.");
    expect(html).toContain("Win the pot, or mine HLO on Solana.");
    expect(html).toContain('href="https://app.hlotrade.xyz">Start predicting</a>');
    expect(html).toContain('href="https://app.hlotrade.xyz/about">Learn more</a>');
    expect(html).toContain('href="https://app.hlotrade.xyz/rewards">Rewards</a>');
    expect(html).toContain('href="https://app.hlotrade.xyz/explore">Explore</a>');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain("https://app.hlotrade.xyz/og-default.png");
    // Canonical HLO logo geometry (zero fake oval)
    expect(html).toContain('x1="162.7" y1="405.3" x2="349.3" y2="106.7"');
    // Zero forbidden vault words
    expect(html).not.toMatch(/jackpot|lottery|prize|motherlode/i);
  });

  it("redirects www.hlotrade.xyz -> hlotrade.xyz and deep app paths on hlotrade.xyz -> app.hlotrade.xyz", async () => {
    const env = makeWorkerEnv();
    const wwwRes = await handle(new Request("https://www.hlotrade.xyz/"), env, { country: "JP" });
    expect(wwwRes.status).toBe(301);
    expect(wwwRes.headers.get("location")).toBe("https://hlotrade.xyz/");

    const deepRes = await handle(new Request("https://hlotrade.xyz/predict/5"), env, { country: "JP" });
    expect(deepRes.status).toBe(302);
    expect(deepRes.headers.get("location")).toBe("https://app.hlotrade.xyz/predict/5");

    const favRes = await handle(new Request("https://hlotrade.xyz/halo.svg"), env, { country: "JP" });
    expect(favRes.status).toBe(200);
    expect(favRes.headers.get("content-type")).toBe("image/svg+xml");
  });

  it("keeps app.hlotrade.xyz serving the full prediction app and /actions.json unchanged", async () => {
    const env = makeWorkerEnv();
    const appRes = await handle(new Request("https://app.hlotrade.xyz/"), env, { country: "JP" });
    expect(appRes.status).toBe(200);
    expect(appRes.headers.get("cache-control")).toBe("no-cache");
    expect(await appRes.text()).toContain('<div id="root"></div>');

    const actionsRes = await handle(new Request("https://app.hlotrade.xyz/actions.json"), env, { country: "JP" });
    expect(actionsRes.status).toBe(200);
    const body = (await actionsRes.json()) as { rules: { pathPattern: string }[] };
    expect(body.rules[0].pathPattern).toBe("/predict/*");
  });
});

describe("App Light / Dark Mode Toggle", () => {
  it("toggles between light and dark themes, persists to localStorage, and restores cleanly via initTheme()", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#F6F8FA";
    document.head.appendChild(meta);

    try {
      initTheme();
      expect(document.documentElement.dataset.theme).toBe("light");

      render(
        <ConfigProvider value={DEVNET_CFG}>
          <SessionProvider>
            <TopBar
              tab="bets"
              onTab={() => undefined}
              onOpenSwap={() => undefined}
              onOpenFaucet={() => undefined}
            />
          </SessionProvider>
        </ConfigProvider>,
      );

      const toDarkBtn = screen.getByRole("button", { name: "Switch to dark mode" });
      fireEvent.click(toDarkBtn);
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
      expect(meta.getAttribute("content")).toBe("#06090C");

      // Restores dark theme on fresh initTheme()
      delete document.documentElement.dataset.theme;
      expect(initTheme()).toBe("dark");
      expect(document.documentElement.dataset.theme).toBe("dark");

      // Toggles cleanly back to light
      const toLightBtn = screen.getByRole("button", { name: "Switch to light mode" });
      fireEvent.click(toLightBtn);
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
      expect(meta.getAttribute("content")).toBe("#F6F8FA");
    } finally {
      meta.remove();
    }
  });
});
