import type { ReactNode } from "react";
import type { Tab } from "../App";
import type { BetFilter } from "./bets/BetsScreen";

const icon = (path: ReactNode) => (
  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const MORE_TABS: readonly Tab[] = ["explore", "tokenomics", "more"];

export function BottomNav({
  tab,
  betsFilter,
  onTab,
  onMyBets,
  onNewBet,
}: {
  tab: Tab;
  betsFilter: BetFilter;
  onTab(t: Tab): void;
  onMyBets(): void;
  onNewBet(): void;
}) {
  const isMyBets = tab === "bets" && betsFilter === "mine";
  const isBetsHome = tab === "bets" && !isMyBets;
  const isMore = MORE_TABS.includes(tab);

  return (
    <nav className="bottom-nav" aria-label="Main">
      <button
        type="button"
        className={`bottom-btn ${isBetsHome ? "on" : ""}`}
        aria-current={isBetsHome ? "page" : undefined}
        onClick={() => onTab("bets")}
      >
        {icon(<><path d="M4 6h16M4 12h16M4 18h10" /></>)}
        Bets
      </button>
      <button type="button" className="bottom-btn bottom-cta" onClick={onNewBet}>
        {icon(<><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>)}
        + New Bet
      </button>
      <button
        type="button"
        className={`bottom-btn ${isMyBets ? "on" : ""}`}
        aria-current={isMyBets ? "page" : undefined}
        onClick={onMyBets}
      >
        {icon(<><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>)}
        My Bets
      </button>
      <button
        type="button"
        className={`bottom-btn ${tab === "rewards" ? "on" : ""}`}
        aria-current={tab === "rewards" ? "page" : undefined}
        onClick={() => onTab("rewards")}
      >
        {icon(<><circle cx="12" cy="12" r="8" /><ellipse cx="12" cy="12" rx="4" ry="2.2" transform="rotate(-14 12 12)" /></>)}
        Rewards
      </button>
      <button
        type="button"
        className={`bottom-btn ${isMore ? "on" : ""}`}
        aria-current={isMore ? "page" : undefined}
        onClick={() => onTab("more")}
      >
        {icon(<><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>)}
        More
      </button>
    </nav>
  );
}
