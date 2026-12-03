import { useRewards } from "../../rewards/useRewards";
import { useSession } from "../../wallet/session";
import { CoinIcon } from "../CoinIcon";
import { HaloLogo } from "../Logo";
import { requestBuyHlo } from "../TopBar";
import { ProtocolCard } from "./ProtocolCard";
import { StakingCard } from "./StakingCard";
import { VaultCard } from "./VaultCard";
import { YoursCard } from "./YoursCard";

/** Rewards screen: plain-English loser-mining explainer, Yours + The Vault, Staking + Protocol. */
export function RewardsScreen() {
  const { session } = useSession();
  const user = session.kind === "wallet" ? session.address : null;
  const { state, reload } = useRewards(user);

  const headerBanner = (
    <section className="card rewards-banner">
      <div className="row between wrap" style={{ gap: 12 }}>
        <div>
          <h1 className="page-title" style={{ margin: "0 0 4px", fontSize: 24 }}>
            Win the pot, or earn HLO when a bet doesn&apos;t go your way.
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            Every settled bet takes a 2% fee. Losing wallets earn HLO rewards and build points toward the vault — claim 90% instantly any time, or stake HLO for 24-hour buyback drips.
          </p>
        </div>
        <div className="row wrap">
          <button type="button" className="btn primary with-icon" onClick={() => requestBuyHlo()}>
            <HaloLogo size={18} />
            <CoinIcon coin="USDC" size={18} />
            Swap HLO
          </button>
          <button type="button" className="btn small" onClick={() => void reload()}>
            Refresh
          </button>
        </div>
      </div>
    </section>
  );

  if (state.kind === "loading") {
    return (
      <>
        {headerBanner}
        <section className="card">
          <p className="muted" style={{ margin: 0 }}>Loading Solana rewards and staking state…</p>
        </section>
      </>
    );
  }

  if (state.kind === "error") {
    return (
      <>
        {headerBanner}
        <section className="card">
          <h2 className="card-h">Rewards unavailable right now</h2>
          <p className="muted">Could not reach Solana RPC to read rewards state. Creating and joining bets still works.</p>
          <p className="muted small">{state.message}</p>
          <button type="button" className="btn" onClick={() => void reload()}>Try again</button>
        </section>
      </>
    );
  }

  return (
    <>
      {headerBanner}
      <div className="grid2">
        <YoursCard data={state.data} onReload={reload} />
        <VaultCard data={state.data} />
        <StakingCard data={state.data} onReload={reload} />
        <ProtocolCard data={state.data} />
      </div>
    </>
  );
}
