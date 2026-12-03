import type { Tab } from "../App";
import { useConfig } from "../config/context";
import { useTheme } from "./theme";

export function MoreScreen({
  onTab,
  onOpenSwap,
  onOpenFaucet,
}: {
  onTab(t: Tab): void;
  onOpenSwap(): void;
  onOpenFaucet(): void;
}) {
  const cfg = useConfig();
  const { theme, toggleTheme } = useTheme();

  return (
    <section className="detail-wrap">
      <h1 className="page-title">More</h1>
      {cfg.cluster === "devnet" && (
        <button type="button" className="more-row" onClick={onOpenFaucet}>
          <span>
            <strong>Get Free $1,000 Play Dollars</strong>
            <br />
            <span className="muted small">Claim free Devnet dollars to test creating and joining predictions</span>
          </span>
          <span className="muted" aria-hidden="true">›</span>
        </button>
      )}
      <button type="button" className="more-row" onClick={onOpenSwap}>
        <span>
          <strong>Swap HLO</strong>
          <br />
          <span className="muted small">Buy or sell HLO against USDC on Solana</span>
        </span>
        <span className="muted" aria-hidden="true">›</span>
      </button>
      <button type="button" className="more-row" onClick={() => onTab("explore")}>
        <span>
          <strong>Explore</strong>
          <br />
          <span className="muted small">Published reward rounds and verified Solana Merkle proofs</span>
        </span>
        <span className="muted" aria-hidden="true">›</span>
      </button>
      <button type="button" className="more-row" onClick={() => onTab("about")}>
        <span>
          <strong>About</strong>
          <br />
          <span className="muted small">How predictions, missed-call HLO mining, the vault, and buybacks work</span>
        </span>
        <span className="muted" aria-hidden="true">›</span>
      </button>
      <button type="button" className="more-row" onClick={toggleTheme}>
        <span>
          <strong>Appearance</strong>
          <br />
          <span className="muted small">Currently {theme === "dark" ? "Dark mode" : "Light mode"} — tap to switch</span>
        </span>
        <span className="pill pill-plain">{theme === "dark" ? "Dark" : "Light"}</span>
      </button>
    </section>
  );
}
