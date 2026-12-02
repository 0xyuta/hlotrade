import { useConfig } from "../../config/context";
import { useSession } from "../../wallet/session";
import { requestBuyHlo } from "../TopBar";

export function RewardsScreen() {
  const cfg = useConfig();
  const { session } = useSession();

  return (
    <div className="grid2">
      <section className="card">
        <h2 className="card-h">Your HLO rewards</h2>
        {session.kind === "none" ? (
          <p className="muted">Connect a Solana wallet to view your mined HLO, refining share, and claimable rewards.</p>
        ) : (
          <p className="muted">Connected wallet <span className="mono">{session.address.slice(0, 6)}…{session.address.slice(-4)}</span>. Live on-chain claim and refining feeds connect once the Solana program is deployed.</p>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={() => requestBuyHlo()}>Swap USDC / HLO</button>
        </div>
      </section>
      <section className="card">
        <h2 className="card-h">The vault</h2>
        <p className="muted">0.1 HLO enters the vault every minute. Each minute carries a 1-in-{cfg.popOdds} chance the vault pops, distributing 90% to active traders by points and keeping 10% in the vault.</p>
        <div className="stat"><span className="k">Pop odds</span><span className="v">1 in {cfg.popOdds} min</span></div>
        <div className="stat"><span className="k">Program</span><span className="v mono small">{cfg.programId.slice(0, 8)}…</span></div>
      </section>
    </div>
  );
}
