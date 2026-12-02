import { useConfig } from "../../config/context";

export function TokenomicsScreen() {
  const cfg = useConfig();
  return (
    <div className="grid2">
      <section className="card">
        <h2 className="card-h">HLO on Solana</h2>
        <div className="stat"><span className="k">Max supply</span><span className="v">5,000,000 HLO (SPL, 9 decimals)</span></div>
        <div className="stat"><span className="k">Trader emission</span><span className="v">1.0 HLO / active minute</span></div>
        <div className="stat"><span className="k">Vault emission</span><span className="v">0.1 HLO / minute</span></div>
        <div className="stat"><span className="k">Vault pop odds</span><span className="v">1 in {cfg.popOdds} minutes (90% out, 10% kept)</span></div>
        <div className="stat"><span className="k">Claim refining</span><span className="v">90% minted, 10% to unclaimed holders</span></div>
        <div className="stat"><span className="k">Buyback split</span><span className="v">90% burned, 10% dripped to stakers</span></div>
      </section>
      <section className="card">
        <h2 className="card-h">Program &amp; accounts</h2>
        <div className="stat">
          <span className="k">HLO Program</span>
          <span className="v mono small">
            <a href={`https://solscan.io/account/${cfg.programId}`} target="_blank" rel="noreferrer">{cfg.programId.slice(0, 8)}…{cfg.programId.slice(-6)}</a>
          </span>
        </div>
        <div className="stat">
          <span className="k">Builder authority</span>
          <span className="v mono small">{cfg.builder.slice(0, 8)}…{cfg.builder.slice(-6)}</span>
        </div>
        <div className="stat"><span className="k">Builder fee</span><span className="v">{cfg.builderFeeBps} bps</span></div>
      </section>
    </div>
  );
}
