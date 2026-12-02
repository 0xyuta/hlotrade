export type MarketCategory = "all" | "crypto" | "equities" | "commodities" | "fx" | "pre-ipo";

export const MARKET_CATEGORIES: readonly { id: MarketCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "crypto", label: "Crypto" },
  { id: "equities", label: "Equities" },
  { id: "commodities", label: "Commodities" },
  { id: "fx", label: "FX" },
  { id: "pre-ipo", label: "Pre-IPO" },
];

const PRE_IPO_SYMBOLS = new Set(["SPCX", "ANT", "OAI", "OPENAI", "STRIPE", "ANTHROPIC", "DATABRICKS", "ANDURIL"]);
const FX_RE = /^(USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD){2}$/;

/** Classifies a Phoenix market into one of the 5 display categories. */
export function classifyPhoenixMarket(args: {
  symbol: string;
  assetClass?: string | null;
  description?: string | null;
}): Exclude<MarketCategory, "all"> {
  const sym = args.symbol.toUpperCase();
  const desc = (args.description ?? "").toLowerCase();
  if (PRE_IPO_SYMBOLS.has(sym) || /pre-ipo|private company|privately held/.test(desc)) {
    return "pre-ipo";
  }
  const ac = (args.assetClass ?? "").toLowerCase();
  if (ac === "crypto") return "crypto";
  if (ac === "commodities" || ac === "commodity") return "commodities";
  if (ac === "fx" || ac === "forex" || (!ac && FX_RE.test(sym))) return "fx";
  if (ac === "equities" || ac === "equity" || ac === "etf") return "equities";
  return FX_RE.test(sym) ? "fx" : "crypto";
}

export interface PhoenixMarketRow {
  symbol: string;
  name: string;
  category: Exclude<MarketCategory, "all">;
  logoUri: string | null;
  status: string;
  markPx: number;
  indexPx: number;
  prevDayPx: number;
  fundingHourly: number;
  openInterestUsd: number;
  dayVolumeUsd: number;
  maxLeverage: number;
  baseLotsDecimals: number;
  tickSize: number;
  isolatedOnly: boolean;
}

export const COIN_KEY = "hlo:solana:coin";
export const DEFAULT_SLIPPAGE_PCT = 1;

export function coinFromLink(search: string): string | null {
  const c = new URLSearchParams(search).get("coin")?.trim();
  return c && /^[A-Za-z0-9._-]{1,20}$/.test(c) ? c.toUpperCase() : null;
}

export function change24h(now: number, prev: number): number {
  if (!(now > 0) || !(prev > 0)) return NaN;
  return ((now - prev) / prev) * 100;
}

export function sizeFromMargin(marginUsd: number, leverage: number, price: number, decimals: number): string {
  if (!(marginUsd > 0) || !(leverage > 0) || !(price > 0)) return "0";
  const raw = (marginUsd * leverage) / price;
  const factor = 10 ** Math.max(0, Math.min(decimals, 6));
  const floored = Math.floor(raw * factor) / factor;
  return floored > 0 ? floored.toFixed(Math.max(0, Math.min(decimals, 6))).replace(/\.?0+$/, "") : "0";
}

export function limitFromPct(ref: number, pct: number): string {
  if (!(ref > 0)) return "";
  const v = ref * (1 + pct / 100);
  const dec = v >= 1000 ? 1 : v >= 10 ? 2 : v >= 1 ? 3 : 5;
  return v.toFixed(dec);
}

export function estimateLiq(entry: number, isLong: boolean, leverage: number, maxLeverage: number): number | null {
  if (!(entry > 0) || !(leverage > 0)) return null;
  const mmr = 0.5 / Math.max(maxLeverage, 1);
  const move = 1 / leverage - mmr;
  if (move <= 0) return null;
  const px = isLong ? entry * (1 - move) : entry * (1 + move);
  return px > 0 ? px : null;
}

export function pricePrecision(px: number): number {
  if (!(px > 0)) return 2;
  if (px >= 10_000) return 1;
  if (px >= 100) return 2;
  if (px >= 1) return 3;
  if (px >= 0.01) return 5;
  return 6;
}
