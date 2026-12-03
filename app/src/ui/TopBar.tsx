import type { Tab } from "../App";
import { useConfig } from "../config/context";
import { HaloLogo } from "./Logo";
import { useTheme } from "./theme";
import { useNarrow } from "./useNarrow";
import { WalletButton } from "./WalletButton";

export const BUY_HLO_EVENT = "hlo:buy-hlo";
export const OPEN_TRANSFER_EVENT = "hlo:open-transfer";

export function requestBuyHlo() {
  window.dispatchEvent(new CustomEvent(BUY_HLO_EVENT));
}

export function requestTransfer(dir: "deposit" | "withdraw") {
  window.dispatchEvent(new CustomEvent(OPEN_TRANSFER_EVENT, { detail: dir }));
}

const TABS: { tab: Tab; label: string }[] = [
  { tab: "bets", label: "Predict" },
  { tab: "rewards", label: "Rewards" },
  { tab: "explore", label: "Explore" },
  { tab: "about", label: "About" },
];

export function TopBar({
  tab,
  onTab,
  onOpenSwap,
  onOpenFaucet,
}: {
  tab: Tab;
  onTab(t: Tab): void;
  onOpenSwap(): void;
  onOpenFaucet(): void;
}) {
  const cfg = useConfig();
  const narrow = useNarrow();
  const { theme, toggleTheme } = useTheme();

  return (
    <header className="topbar">
      <a
        className="brand"
        href="/"
        aria-label="HLO"
        onClick={(e) => {
          e.preventDefault();
          onTab("bets");
        }}
      >
        <HaloLogo size={28} />
        <span className="brand-name">HLO</span>
      </a>
      {!narrow && (
        <nav className="nav" aria-label="Main navigation">
          {TABS.map((t) => (
            <button key={t.tab} className={`nav-btn ${tab === t.tab ? "on" : ""}`} onClick={() => onTab(t.tab)}>
              {t.label}
            </button>
          ))}
        </nav>
      )}
      {cfg.cluster !== "mainnet-beta" && (
        <span className="net-pill">Devnet Demo</span>
      )}
      <div className="topbar-actions">
        <button
          type="button"
          className="btn small theme-btn"
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          onClick={toggleTheme}
        >
          {theme === "dark" ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
        <button type="button" className="btn small with-icon" onClick={onOpenSwap}>
          <HaloLogo size={15} />
          Swap HLO
        </button>
        {cfg.cluster === "devnet" && (
          <button type="button" className="btn small hide-narrow" onClick={onOpenFaucet}>
            Free Play $
          </button>
        )}
        <WalletButton onOpenFaucet={onOpenFaucet} />
      </div>
    </header>
  );
}
