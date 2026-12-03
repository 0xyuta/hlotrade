import type { Tab } from "../App";
import { useConfig } from "../config/context";
import { HaloLogo } from "./Logo";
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
  { tab: "tokenomics", label: "Tokenomics" },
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
