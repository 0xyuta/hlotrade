import { useMemo, useState } from "react";
import { change24h, MARKET_CATEGORIES, type MarketCategory } from "../../phoenix/categories";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { CoinIcon } from "../CoinIcon";
import { fmtCompactUsd, fmtPct, fmtPx } from "../format";

/** Mobile-first market directory grouped by category with Phoenix CDN icons. */
export function MarketList({ onPick }: { onPick(coin: string): void }) {
  const { markets, price, error } = usePhoenix();
  const [cat, setCat] = useState<MarketCategory>("all");
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    const query = q.trim().toLowerCase();
    return markets
      .filter((m) => (cat === "all" || m.category === cat) && (!query || m.symbol.toLowerCase().includes(query) || m.name.toLowerCase().includes(query)))
      .slice(0, 200);
  }, [markets, cat, q]);

  return (
    <section className="market-list">
      <h1 className="page-title">Markets</h1>
      <input className="input market-search" placeholder="Search 115 Solana markets" aria-label="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="cat-pills" role="tablist" aria-label="Market categories">
        {MARKET_CATEGORIES.map((c) => (
          <button key={c.id} role="tab" aria-selected={cat === c.id} className={`cat-pill ${cat === c.id ? "on" : ""}`} onClick={() => setCat(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
      {error && <p className="error small">{error}</p>}
      {markets.length === 0 && !error && <p className="muted small">Loading markets…</p>}
      {markets.length > 0 && list.length === 0 && <p className="muted small">No market matches.</p>}
      {list.map((m) => {
        const px = price(m.symbol) ?? m.markPx;
        const ch = change24h(px, m.prevDayPx);
        return (
          <button key={m.symbol} className="market-row" onClick={() => onPick(m.symbol)}>
            <CoinIcon coin={m.symbol} size={40} logoUri={m.logoUri} />
            <span className="market-main">
              <span>
                <span className="market-name">{m.symbol}</span>
                <span className="market-lev">{m.maxLeverage}×</span>
              </span>
              <span className="muted small">{m.name} · {fmtCompactUsd(m.dayVolumeUsd)} vol</span>
            </span>
            <span className="market-side">
              <span className="market-px">{fmtPx(px)}</span>
              <span className={`num small ${Number.isFinite(ch) ? (ch >= 0 ? "up" : "down") : "muted"}`}>{fmtPct(ch)}</span>
            </span>
          </button>
        );
      })}
    </section>
  );
}
