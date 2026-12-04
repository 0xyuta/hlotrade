import { createPhoenixClient, type PhoenixClient } from "@ellipsis-labs/rise";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConfig } from "../config/context";
import { classifyPhoenixMarket, type PhoenixMarketRow } from "./categories";

export interface PhoenixContextValue {
  client: PhoenixClient;
  markets: readonly PhoenixMarketRow[];
  ready: boolean;
  error: string | null;
  market(symbol: string): PhoenixMarketRow | null;
  price(symbol: string): number | null;
}

const PhoenixCtx = createContext<PhoenixContextValue | null>(null);

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function PhoenixProvider({ children }: { children: ReactNode }) {
  const cfg = useConfig();
  const clientRef = useRef<PhoenixClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = createPhoenixClient({
      apiUrl: cfg.phoenixApi,
      rpcUrl: cfg.solanaRpc,
      ws: { connectMode: "lazy", url: cfg.phoenixWs },
      exchangeMetadata: { stream: false },
      flight: { builderAuthority: cfg.builder as never },
    });
  }
  const client = clientRef.current;

  const [markets, setMarkets] = useState<PhoenixMarketRow[]>([]);
  const [mids, setMids] = useState<Record<string, number>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const refreshMarkPrices = async () => {
      try {
        const res = await client.api.markets().getLatestMarketsStats();
        if (dead) return;
        const list = Array.isArray(res.markets) ? res.markets : Object.values(res.markets ?? {});
        const next: Record<string, number> = {};
        for (const item of list as Record<string, unknown>[]) {
          const sym = typeof item.symbol === "string" ? item.symbol : "";
          const px = toNum(item.mark_price ?? item.oracle_price, NaN);
          if (sym && Number.isFinite(px) && px > 0) next[sym] = px;
        }
        if (Object.keys(next).length > 0) {
          setMids((prev) => ({ ...prev, ...next }));
        }
      } catch {
        // Non-fatal: keep last known mark prices until next 15s refresh
      }
    };

    const load = async () => {
      try {
        const snap = await client.exchange.ready();
        if (dead) return;
        const rows: PhoenixMarketRow[] = (snap.markets as unknown as Record<string, unknown>[])
          .filter((m) => m.marketStatus === "active")
          .map((m) => {
            const meta = (m.metadata ?? {}) as Record<string, unknown>;
            const stats = (m.statsSnapshot ?? {}) as Record<string, unknown>;
            const tiers = (m.leverageTiers ?? []) as { maxLeverage?: number }[];
            const maxLev = tiers.reduce((mx, t) => Math.max(mx, toNum(t.maxLeverage, 1)), 1);
            const mark = toNum(stats.markPrice ?? stats.markPx ?? stats.lastPrice ?? stats.indexPrice, 0);
            const idx = toNum(stats.indexPrice ?? stats.oraclePrice, mark);
            const ch24 = toNum(stats.priceChange24h ?? stats.change24h, NaN);
            const pct24 = toNum(stats.priceChangePercent24h ?? stats.changePercent24h, NaN);
            let prev = toNum(stats.prevDayPrice ?? stats.open24h, 0);
            if (!(prev > 0) && mark > 0) {
              if (Number.isFinite(ch24)) prev = mark - ch24;
              else if (Number.isFinite(pct24) && pct24 !== -100) prev = mark / (1 + pct24 / 100);
            }
            return {
              symbol: String(m.symbol),
              name: String(meta.name ?? m.symbol),
              category: classifyPhoenixMarket({
                symbol: String(m.symbol),
                assetClass: meta.assetClass as string | null | undefined,
                description: meta.description as string | null | undefined,
              }),
              logoUri: typeof meta.logoUri === "string" ? meta.logoUri : null,
              status: String(m.marketStatus ?? "active"),
              markPx: mark,
              indexPx: idx,
              prevDayPx: prev,
              fundingHourly: toNum(stats.fundingRate ?? stats.hourlyFundingRate, 0),
              openInterestUsd: toNum(stats.openInterestUsd ?? stats.openInterestNotional, 0),
              dayVolumeUsd: toNum(stats.volume24hUsd ?? stats.quoteVolume24h ?? stats.volume24h, 0),
              maxLeverage: Math.round(maxLev),
              baseLotsDecimals: toNum(m.baseLotsDecimals, 2),
              tickSize: toNum(m.tickSize, 10),
              isolatedOnly: Boolean(m.isolatedOnly),
            };
          })
          .sort((a, b) => b.dayVolumeUsd - a.dayVolumeUsd || a.symbol.localeCompare(b.symbol));

        setMarkets(rows);
        setReady(true);
        setError(null);

        void refreshMarkPrices();
        pollTimer = setInterval(() => void refreshMarkPrices(), 15_000);
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : "Could not load Phoenix markets.");
      }
    };

    void load();
    return () => {
      dead = true;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [client]);

  useEffect(() => {
    return () => {
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, []);

  const bySymbol = useMemo(() => new Map(markets.map((m) => [m.symbol, m])), [markets]);
  const market = useCallback((symbol: string) => bySymbol.get(symbol) ?? null, [bySymbol]);
  const price = useCallback(
    (symbol: string) => {
      const live = mids[symbol];
      if (live !== undefined && live > 0) return live;
      const m = bySymbol.get(symbol);
      return m && m.markPx > 0 ? m.markPx : null;
    },
    [bySymbol, mids],
  );

  const value = useMemo<PhoenixContextValue>(
    () => ({ client, markets, ready, error, market, price }),
    [client, markets, ready, error, market, price],
  );

  return <PhoenixCtx.Provider value={value}>{children}</PhoenixCtx.Provider>;
}

export function usePhoenix(): PhoenixContextValue {
  const ctx = useContext(PhoenixCtx);
  if (!ctx) throw new Error("usePhoenix must be used inside PhoenixProvider");
  return ctx;
}
