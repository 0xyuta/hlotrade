import { CandlestickSeries, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { pricePrecision } from "../../phoenix/categories";
import { usePhoenix } from "../../phoenix/PhoenixProvider";

const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
type ChartInterval = (typeof INTERVALS)[number];

const LOOKBACK_MS: Record<ChartInterval, number> = {
  "1m": 4 * 3_600_000,
  "5m": 18 * 3_600_000,
  "15m": 48 * 3_600_000,
  "1h": 7 * 86_400_000,
  "4h": 30 * 86_400_000,
  "1d": 120 * 86_400_000,
};

interface Bar {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function parseCandles(raw: unknown): Bar[] {
  const arr = Array.isArray(raw)
    ? raw
    : ((raw as { data?: unknown[]; candles?: unknown[] })?.data ?? (raw as { candles?: unknown[] })?.candles ?? []);
  const out: Bar[] = [];
  for (const r of arr as Record<string, unknown>[]) {
    const rawTime = Number(r.time ?? r.t ?? r.timestamp);
    const open = Number(r.open ?? r.o ?? r.markOpen);
    const high = Number(r.high ?? r.h ?? r.markHigh);
    const low = Number(r.low ?? r.l ?? r.markLow);
    const close = Number(r.close ?? r.c ?? r.markClose);
    if (!Number.isFinite(rawTime) || !Number.isFinite(open) || !Number.isFinite(close)) continue;
    const sec = rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
    out.push({ time: sec as UTCTimestamp, open, high, low, close });
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((b, i, a) => i === a.length - 1 || a[i + 1].time !== b.time);
}

export function Chart({ coin }: { coin: string }) {
  const { client, market, price } = usePhoenix();
  const m = market(coin);
  const livePx = price(coin);
  const decimals = pricePrecision(livePx ?? m?.markPx ?? 100);
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lastBar = useRef<Bar | null>(null);
  const [interval, setInterval_] = useState<ChartInterval>("15m");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const c = createChart(el.current, {
      autoSize: true,
      layout: { background: { color: css("--card") }, textColor: css("--muted"), fontFamily: css("--mono"), attributionLogo: false },
      grid: { vertLines: { color: css("--line") }, horzLines: { color: css("--line") } },
      rightPriceScale: { borderColor: css("--line") },
      timeScale: { borderColor: css("--line"), timeVisible: true },
      handleScroll: { vertTouchDrag: false },
    });
    series.current = c.addSeries(CandlestickSeries, {
      upColor: css("--up"),
      downColor: css("--down"),
      borderVisible: false,
      wickUpColor: css("--up"),
      wickDownColor: css("--down"),
    });
    chart.current = c;
    return () => {
      c.remove();
      chart.current = null;
      series.current = null;
    };
  }, []);

  useEffect(() => {
    series.current?.applyOptions({
      priceFormat: { type: "price", precision: decimals, minMove: 10 ** -decimals },
    });
  }, [decimals, coin]);

  useEffect(() => {
    let dead = false;
    setError(null);
    lastBar.current = null;
    series.current?.setData([]);

    const load = async (fit: boolean) => {
      try {
        const end = Date.now();
        const start = end - LOOKBACK_MS[interval];
        const raw = await client.api.candles().getCandles(coin, {
          timeframe: interval,
          startTime: start,
          endTime: end,
        } as never);
        if (dead || !series.current) return;
        const bars = parseCandles(raw);
        series.current.setData(bars);
        lastBar.current = bars[bars.length - 1] ?? null;
        if (fit) chart.current?.timeScale().fitContent();
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : "Could not load chart candles.");
      }
    };

    void load(true);
    const id = setInterval(() => void load(false), 30_000);
    return () => {
      dead = true;
      clearInterval(id);
    };
  }, [client, coin, interval]);

  // Keep the latest bar's close live as mid ticks arrive
  useEffect(() => {
    if (!livePx || !lastBar.current || !series.current) return;
    const b = lastBar.current;
    const updated: Bar = {
      ...b,
      high: Math.max(b.high, livePx),
      low: Math.min(b.low, livePx),
      close: livePx,
    };
    lastBar.current = updated;
    series.current.update(updated);
  }, [livePx]);

  return (
    <section className="card chart-card">
      <div className="row between wrap">
        <div className="seg" role="group" aria-label="Chart interval">
          {INTERVALS.map((i) => (
            <button key={i} className={i === interval ? "on" : ""} onClick={() => setInterval_(i)}>
              {i}
            </button>
          ))}
        </div>
        <a className="faint small" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charts by TradingView</a>
      </div>
      {error && <p className="error small">{error}</p>}
      <div ref={el} className="chart" />
    </section>
  );
}
