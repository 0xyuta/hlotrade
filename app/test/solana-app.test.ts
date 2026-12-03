import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import devJson from "../src/config/dev.json" with { type: "json" };
import mainnetJson from "../src/config/mainnet.json" with { type: "json" };
import { COIN_ICONS_ORIGIN, connectSources, cspFor } from "../src/config/csp";
import { validateConfig } from "../src/config/validate";
import {
  change24h,
  classifyPhoenixMarket,
  coinFromLink,
  estimateLiq,
  limitFromPct,
  sizeFromMargin,
} from "../src/phoenix/categories";
import { isUserRejection, solanaCapable, WALLET_STANDARD_USER_REJECTED, type SolanaWalletLike } from "../src/wallet/solana";
import { buildComputeBudgetIxs, FLIGHT_ORDER_CU } from "../src/wallet/tx";
import { handle } from "../worker/index";

describe("Solana app config & CSP", () => {
  it("validates mainnet.json and dev.json cleanly", () => {
    const m = validateConfig(mainnetJson);
    const d = validateConfig(devJson);
    expect(m.kind).toBe("ok");
    expect(d.kind).toBe("ok");
    if (m.kind === "ok") {
      expect(m.config.builderFeeBps).toBe(5);
      expect(m.config.popOdds).toBe(60);
      const srcs = connectSources(m.config);
      expect(srcs).toContain("'self'");
      expect(srcs).toContain("https://perp-api.phoenix.trade");
      expect(srcs).toContain("wss://perp-api.phoenix.trade");
      expect(m.config.jupiterApi).toBe("/api/jup");
      const csp = cspFor(m.config);
      expect(csp).toContain(`img-src 'self' data: ${COIN_ICONS_ORIGIN}`);
      expect(csp).toContain("script-src 'self' https://static.cloudflareinsights.com");
      expect(csp).toContain("https://cloudflareinsights.com");
    }
  });
});

describe("Phoenix market categories & order math", () => {
  it("classifies Crypto, Equities, Commodities, FX, and Pre-IPO accurately", () => {
    expect(classifyPhoenixMarket({ symbol: "SOL", assetClass: "crypto" })).toBe("crypto");
    expect(classifyPhoenixMarket({ symbol: "AMD", assetClass: "equities" })).toBe("equities");
    expect(classifyPhoenixMarket({ symbol: "GOLD", assetClass: "commodities" })).toBe("commodities");
    expect(classifyPhoenixMarket({ symbol: "EURUSD", assetClass: null })).toBe("fx");
    expect(classifyPhoenixMarket({ symbol: "USDJPY", assetClass: null })).toBe("fx");
    expect(classifyPhoenixMarket({ symbol: "SPCX", assetClass: "equities", description: "SpaceX" })).toBe("pre-ipo");
    expect(classifyPhoenixMarket({ symbol: "ANT", assetClass: "equities", description: "Anthropic" })).toBe("pre-ipo");
  });

  it("computes size, limit presets, liquidation estimate, 24h change, and coin links", () => {
    expect(sizeFromMargin(100, 5, 200, 2)).toBe("2.5");
    expect(limitFromPct(100, -5)).toBe("95.00");
    expect(estimateLiq(100, true, 10, 20)).toBeCloseTo(92.5, 4);
    expect(change24h(110, 100)).toBeCloseTo(10, 4);
    expect(coinFromLink("?coin=sol")).toBe("SOL");
    expect(coinFromLink("?coin=../../bad")).toBeNull();
  });
});

describe("Solana Wallet Standard & compute budget", () => {
  it("detects v0-capable Solflare/Phantom wallets and typed rejections", () => {
    const good: SolanaWalletLike = {
      name: "Solflare",
      icon: "",
      chains: ["solana:mainnet"],
      accounts: [],
      features: {
        "standard:connect": { connect: async () => ({ accounts: [] }) },
        "solana:signTransaction": { supportedTransactionVersions: ["legacy", 0], signTransaction: async () => [] },
      },
    };
    expect(solanaCapable(good, "solana:mainnet")).toBe(true);
    expect(solanaCapable(good, "solana:devnet")).toBe(false);
    expect(isUserRejection({ code: 4001 })).toBe(true);
    expect(isUserRejection({ context: { __code: WALLET_STANDARD_USER_REJECTED } })).toBe(true);
    expect(isUserRejection(new Error("rpc timeout"))).toBe(false);
  });

  it("prepends SetComputeUnitLimit(450_000) and priority fee for Flight orders", () => {
    const ixs = buildComputeBudgetIxs(FLIGHT_ORDER_CU, 10_000n);
    expect(ixs).toHaveLength(2);
    expect(new DataView(ixs[0].data!.buffer).getUint32(1, true)).toBe(450_000);
    expect(new DataView(ixs[1].data!.buffer).getBigUint64(1, true)).toBe(10_000n);
  });
});

describe("OrderForm UX & Worker guardrails", () => {
  it("OrderForm has no pre-order fee % banner and no Post-Only toggle", () => {
    const src = readFileSync(new URL("../src/ui/trade/OrderForm.tsx", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    expect(src).not.toMatch(/builder fee|0\.05%|0\.1%|post[- ]?only/i);
  });

  it("Cloudflare Worker blocks restricted countries and sets security headers", async () => {
    const env = {
      ASSETS: { fetch: async () => new Response("ok", { status: 200 }) },
      REGISTRY: {} as never,
      HLO_NETWORK: "solana",
    };
    const blocked = await handle(new Request("https://app.hlotrade.xyz/"), env, { country: "US" });
    expect(blocked.status).toBe(451);
    expect(blocked.headers.get("X-Frame-Options")).toBe("DENY");

    const ok = await handle(new Request("https://app.hlotrade.xyz/"), env, { country: "JP" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
