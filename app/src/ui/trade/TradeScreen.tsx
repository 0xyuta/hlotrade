import { Suspense, useEffect, useRef, useState } from "react";
import { COIN_KEY } from "../../phoenix/categories";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { ErrorBoundary, useRetryableLazy } from "../ErrorBoundary";
import { Loading } from "../Loading";
import { useNarrow } from "../useNarrow";
import { AccountTabs } from "./AccountTabs";
import { MarketList } from "./MarketList";
import { MarketPicker } from "./MarketPicker";
import { MarketStats } from "./MarketStats";
import { OrderForm, type OrderResult } from "./OrderForm";

const loadChart = () => import("./Chart").then((m) => ({ default: m.Chart }));

export type TradeView = "markets" | "trade" | "positions";

function readStoredCoin(): string | null {
  try {
    return window.localStorage.getItem(COIN_KEY);
  } catch {
    return null;
  }
}

function storeCoin(c: string) {
  try {
    window.localStorage.setItem(COIN_KEY, c);
  } catch {
    // ignore storage failures
  }
}

export function TradeScreen({ view = "trade", onView, linkCoin = null }: { view?: TradeView; onView?(v: TradeView): void; linkCoin?: string | null }) {
  const { markets } = usePhoenix();
  const narrow = useNarrow();
  const [Chart, retryChart] = useRetryableLazy(loadChart);
  const [coin, setCoin] = useState(() => linkCoin ?? readStoredCoin() ?? "SOL");

  useEffect(() => {
    if (!markets.length || markets.some((m) => m.symbol === coin)) return;
    const stored = readStoredCoin();
    const fallback = stored && markets.some((m) => m.symbol === stored) ? stored : markets.some((m) => m.symbol === "SOL") ? "SOL" : markets[0].symbol;
    setCoin(fallback);
  }, [markets, coin]);

  const [late, setLate] = useState<OrderResult | null>(null);
  const pick = (c: string) => {
    setCoin(c);
    storeCoin(c);
  };

  const chartSeen = useRef(false);
  if (view === "trade") chartSeen.current = true;

  return (
    <div className="trade" data-view={view}>
      {narrow && view === "markets" && (
        <MarketList
          onPick={(c) => {
            pick(c);
            onView?.("trade");
          }}
        />
      )}
      <div className="trade-left">
        <div className="view-trade"><MarketPicker coin={coin} onPick={pick} /></div>
        {chartSeen.current && (
          <div className="view-trade">
            <ErrorBoundary scope="screen" onRetry={retryChart}>
              <Suspense fallback={<Loading />}>
                <Chart coin={coin} />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}
        <div className="view-positions"><AccountTabs /></div>
      </div>
      <div className="trade-right view-trade">
        {late && (
          <div className={`card ${late.ok ? "note" : "error"}`} role="status">
            <p>{late.coin}: {late.text}</p>
            <button className="btn" onClick={() => setLate(null)}>Dismiss</button>
          </div>
        )}
        <OrderForm key={coin} coin={coin} onResult={setLate} />
        <MarketStats coin={coin} />
      </div>
    </div>
  );
}
