import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { fmtPx, fmtUsd } from "../format";

export function MarketStats({ coin }: { coin: string }) {
  const { market, price } = usePhoenix();
  const m = market(coin);
  if (!m) return null;
  const mark = price(coin) ?? m.markPx;
  return (
    <section className="card">
      <h3 className="card-h">{coin} market</h3>
      <div className="stat"><span className="k">Mark</span><span className="v">{fmtPx(mark)}</span></div>
      <div className="stat"><span className="k">Index</span><span className="v">{fmtPx(m.indexPx || mark)}</span></div>
      <div className="stat"><span className="k">Funding (1h)</span><span className="v">{(m.fundingHourly * 100).toFixed(4)}%</span></div>
      <div className="stat"><span className="k">Open interest</span><span className="v">${fmtUsd(m.openInterestUsd, 0)}</span></div>
      <div className="stat"><span className="k">24h volume</span><span className="v">${fmtUsd(m.dayVolumeUsd, 0)}</span></div>
      <div className="stat"><span className="k">Max leverage</span><span className="v">{m.maxLeverage}×{m.isolatedOnly ? " · isolated only" : ""}</span></div>
    </section>
  );
}
