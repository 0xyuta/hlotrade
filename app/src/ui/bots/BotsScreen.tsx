import { useConfig } from "../../config/context";

export function BotsScreen() {
  const cfg = useConfig();
  return (
    <section className="card">
      <h2 className="card-h">Mine with your own Solana bot</h2>
      <p className="muted">Route perpetual orders with `@ellipsis-labs/rise` configured with the HLO builder authority to earn per-minute HLO rewards and rolling vault points.</p>
      <div className="stat"><span className="k">Builder authority</span><span className="v mono small">{cfg.builder}</span></div>
      <div className="stat"><span className="k">Builder fee</span><span className="v">{cfg.builderFeeBps} bps</span></div>
      <p className="muted small" style={{ marginTop: 12 }}>HLO never holds user keys and never runs bots for users.</p>
    </section>
  );
}
