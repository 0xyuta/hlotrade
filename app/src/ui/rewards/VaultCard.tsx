import { useConfig } from "../../config/context";
import { pointsToDisplayMicroUsdc } from "../../rewards/files";
import type { RewardsSnapshot } from "../../rewards/useRewards";
import { solscanUrl } from "../../solana/hloProgram";
import { fmtFeeUnits, fmtHlo } from "../format";

export function VaultCard({ data }: { data: RewardsSnapshot }) {
  const cfg = useConfig();
  const latest = data.latest;
  const ver = latest?.v ?? 3;
  const vaultAmount = latest ? BigInt(latest.vault.amount) : 0n;
  const pointsTotal = latest ? BigInt(latest.vault.pointsTotal) : 0n;
  const odds = latest?.vault.odds ?? cfg.popOdds;
  const userPoints = data.yours?.points ?? 0n;
  const sharePct = pointsTotal > 0n ? (Number((userPoints * 10_000n) / pointsTotal) / 100).toFixed(2) : "0.00";
  const pops = latest?.pops ?? [];
  const lastPop = latest ? latest.vault.lastPopEpoch : -1;

  return (
    <section className="card">
      <div className="row between wrap" style={{ marginBottom: 8 }}>
        <h2 className="card-h" style={{ margin: 0 }}>The Vault</h2>
        <span className="pill pill-brand">1 in {odds} active epochs</span>
      </div>
      <p className="card-sub">
        Each active round adds 10% of loser HLO rewards (up to 6.25 HLO/hour) to the vault. Every active round checks the Solana blockhash; when the vault pops, 90% distributes across everyone holding loser vault points since the last pop.
      </p>

      <div style={{ margin: "10px 0 12px" }}>
        <div className="muted small">Live vault balance</div>
        <div className="big">{fmtHlo(vaultAmount, 4)} HLO</div>
      </div>

      <div className="stat">
        <span className="k">Active loser points since last pop</span>
        <span className="v">${fmtFeeUnits(pointsToDisplayMicroUsdc(pointsTotal, ver))}</span>
      </div>
      {data.yours && (
        <div className="stat">
          <span className="k">Your loser vault points (share)</span>
          <span className="v">${fmtFeeUnits(pointsToDisplayMicroUsdc(userPoints, ver))} ({sharePct}%)</span>
        </div>
      )}
      <div className="stat">
        <span className="k">Last pop epoch</span>
        <span className="v">{lastPop >= 0 ? `#${lastPop}` : "Not popped yet"}</span>
      </div>

      <div style={{ marginTop: 14 }}>
        <div className="muted small" style={{ marginBottom: 6 }}>Recent vault pops</div>
        {pops.length === 0 ? (
          <p className="note" style={{ margin: 0 }}>No vault pops recorded yet.</p>
        ) : (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  <th>Epoch</th>
                  <th>Slot</th>
                  <th className="num">Distributed</th>
                  <th className="num">Holders</th>
                </tr>
              </thead>
              <tbody>
                {pops.slice(0, 6).map((p) => (
                  <tr key={`${p.epoch}-${p.slot}`}>
                    <td className="num">#{p.epoch}</td>
                    <td className="num">
                      <a href={solscanUrl(cfg.cluster, "block", p.slot)} target="_blank" rel="noreferrer">
                        {p.slot}
                      </a>
                    </td>
                    <td className="num up">{fmtHlo(BigInt(p.amount), 2)} HLO</td>
                    <td className="num">{p.recipients}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
