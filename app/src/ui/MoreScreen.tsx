import type { Tab } from "../App";

const ROWS: { tab: Tab; label: string; text: string }[] = [
  { tab: "explore", label: "Explore", text: "Live minutes and verified Solana fills" },
  { tab: "bots", label: "Bots", text: "Mine with your own Solana bot" },
  { tab: "tokenomics", label: "Tokenomics", text: "5M supply cap, mining, the vault, and buybacks" },
];

export function MoreScreen({ onTab }: { onTab(t: Tab): void }) {
  return (
    <section>
      <h1 className="page-title">More</h1>
      {ROWS.map((r) => (
        <button key={r.tab} className="more-row" onClick={() => onTab(r.tab)}>
          <span>
            <strong>{r.label}</strong>
            <br />
            <span className="muted small">{r.text}</span>
          </span>
          <span className="muted" aria-hidden="true">›</span>
        </button>
      ))}
    </section>
  );
}
