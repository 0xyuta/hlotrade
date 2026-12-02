import { useConfig } from "../../config/context";

export function ExploreScreen() {
  const cfg = useConfig();
  return (
    <section className="card">
      <h2 className="card-h">Explore minutes</h2>
      <p className="muted">Every minute settles verified Solana fills into an immutable checkpoint and updates the rolling vault.</p>
      <div className="stat"><span className="k">Rewards feed</span><span className="v mono small">{cfg.rewardsBase}</span></div>
      <div className="stat"><span className="k">Builder</span><span className="v mono small">{cfg.builder}</span></div>
    </section>
  );
}
