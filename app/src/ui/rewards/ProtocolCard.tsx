import { MAX_SUPPLY } from "@hlo/calc";
import { useConfig } from "../../config/context";
import { solscanUrl, type HloOnChainState } from "../../solana/hloProgram";
import { fmtHlo, shortAddr } from "../format";

export function ProtocolCard({ chain }: { chain: HloOnChainState | null }) {
  const cfg = useConfig();
  const c = chain?.config ?? null;
  const supply = chain?.mintSupply ?? 0n;
  const capPct = MAX_SUPPLY > 0n ? (Number((supply * 10_000n) / MAX_SUPPLY) / 100).toFixed(2) : "0.00";

  return (
    <section className="card">
      <h3 className="card-h">Protocol &amp; buybacks</h3>
      <p className="card-sub">
        Settled prediction fees buy back HLO on Solana hourly: 90% of bought HLO is burned permanently (expanding supply room under the 5M cap) and 10% flows to stakers.
      </p>

      <div className="grid2">
        <div>
          <div className="stat">
            <span className="k">Circulating HLO / cap</span>
            <span className="v">{fmtHlo(supply, 2)} / {fmtHlo(MAX_SUPPLY, 0)} ({capPct}%)</span>
          </div>
          <div className="stat">
            <span className="k">Total HLO burned</span>
            <span className="v up">{fmtHlo(c?.totalBurned ?? 0n, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Total paid on claims (90%)</span>
            <span className="v">{fmtHlo(c?.totalPaid ?? 0n, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Total refined (10%)</span>
            <span className="v">{fmtHlo(c?.totalRefined ?? 0n, 4)} HLO</span>
          </div>
        </div>
        <div>
          <div className="stat">
            <span className="k">Latest settled round</span>
            <span className="v">{c?.hasSettled ? `#${c.latestEpoch.toString()}` : "None yet"}</span>
          </div>
          <div className="stat">
            <span className="k">Reference Solana slot</span>
            <span className="v">
              {c?.hasSettled ? (
                <a href={solscanUrl(cfg.cluster, "block", c.latestSlot)} target="_blank" rel="noreferrer">
                  {c.latestSlot.toString()}
                </a>
              ) : (
                "—"
              )}
            </span>
          </div>
          <div className="stat">
            <span className="k">Settled Merkle root</span>
            <span className="v mono">{c?.hasSettled ? shortAddr(c.latestRoot) : "—"}</span>
          </div>
          <div className="stat">
            <span className="k">Programs</span>
            <span className="v">
              <a href={solscanUrl(cfg.cluster, "account", cfg.programId)} target="_blank" rel="noreferrer">
                HLO ({shortAddr(cfg.programId)})
              </a>
              {" · "}
              <a href={solscanUrl(cfg.cluster, "account", cfg.betsProgramId)} target="_blank" rel="noreferrer">
                Escrow ({shortAddr(cfg.betsProgramId)})
              </a>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
