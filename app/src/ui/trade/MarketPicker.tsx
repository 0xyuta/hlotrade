import { useEffect, useMemo, useRef, useState } from "react";
import { change24h, MARKET_CATEGORIES, type MarketCategory } from "../../phoenix/categories";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { CoinIcon } from "../CoinIcon";
import { fmtPct, fmtPx } from "../format";

const tone = (n: number) => (Number.isFinite(n) ? (n >= 0 ? "up" : "down") : "muted");

export function MarketPicker({ coin, onPick }: { coin: string; onPick(c: string): void }) {
  const { markets, price, market, error } = usePhoenix();
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState<MarketCategory>("all");
  const [q, setQ] = useState("");
  const m = market(coin);
  const px = price(coin);
  const ch = m && px !== null ? change24h(px, m.prevDayPx) : NaN;
  const anchor = useRef<HTMLDivElement>(null);

  const list = useMemo(() => {
    const query = q.trim().toLowerCase();
    return markets
      .filter((x) => (cat === "all" || x.category === cat) && (!query || x.symbol.toLowerCase().includes(query) || x.name.toLowerCase().includes(query)))
      .slice(0, 200);
  }, [markets, cat, q]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      anchor.current?.querySelector<HTMLElement>("button.picker")?.focus();
    };
    const onDown = (e: MouseEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return (
    <div className="menu-anchor picker-anchor" ref={anchor}>
      <button className="picker" onClick={() => setOpen(!open)} aria-expanded={open}>
        <CoinIcon coin={coin} size={24} logoUri={m?.logoUri} />
        <span className="picker-coin">{coin}-PERP</span>
        <span className="num">{px !== null ? fmtPx(px) : "—"}</span>
        <span className={`num small ${tone(ch)}`}>{fmtPct(ch)}</span>
        <span className="muted small">▾</span>
      </button>
      {error && <p className="error small">{error}</p>}
      {open && (
        <div className="menu picker-menu">
          <input className="input" autoFocus placeholder="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="cat-pills" role="tablist" aria-label="Market categories">
            {MARKET_CATEGORIES.map((c) => (
              <button key={c.id} role="tab" aria-selected={cat === c.id} className={`cat-pill ${cat === c.id ? "on" : ""}`} onClick={() => setCat(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
          <div className="picker-list">
            {list.map((x) => {
              const p = price(x.symbol) ?? x.markPx;
              const c = change24h(p, x.prevDayPx);
              return (
                <button
                  key={x.symbol}
                  className="menu-item picker-row"
                  onClick={() => {
                    onPick(x.symbol);
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <span className="picker-name">
                    <CoinIcon coin={x.symbol} size={20} logoUri={x.logoUri} />
                    <span>
                      {x.symbol} <span className="faint small">{x.maxLeverage}×</span>
                    </span>
                  </span>
                  <span className="num">{fmtPx(p)}</span>
                  <span className={`num small ${tone(c)}`}>{fmtPct(c)}</span>
                </button>
              );
            })}
            {list.length === 0 && <p className="muted small">No market matches.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
