import { useRewards } from "../../rewards/useRewards";
import { useSession } from "../../wallet/session";
import { CoinIcon } from "../CoinIcon";
import { HaloLogo } from "../Logo";
import { requestBuyHlo } from "../TopBar";
import { ProtocolCard } from "./ProtocolCard";
import { StakingCard } from "./StakingCard";
import { VaultCard } from "./VaultCard";
import { YoursCard } from "./YoursCard";

/** Rewards screen: Yours + The Vault on top, Staking + Protocol below, plus Swap popup trigger. */
export function RewardsScreen() {
  const { session } = useSession();
  const user = session.kind === "wallet" ? session.address : null;
  const { state, reload } = useRewards(user);

  const swapBar = (
    <div className="row wrap" style={{ marginBottom: 4 }}>
      <button className="btn primary with-icon" onClick={() => requestBuyHlo()}>
        <HaloLogo size={18} />
        <CoinIcon coin="USDC" size={18} />
        Swap
      </button>
      <span className="muted small">Swap USDC and HLO on Solana.</span>
      <button className="btn small" style={{ marginLeft: "auto" }} onClick={() => void reload()}>
        Refresh
      </button>
    </div>
  );

  if (state.kind === "loading") {
    return (
      <>
        {swapBar}
        <section className="card">
          <p className="muted" style={{ margin: 0 }}>Loading Solana rewards and staking state…</p>
        </section>
      </>
    );
  }

  if (state.kind === "error") {
    return (
      <>
        {swapBar}
        <section className="card">
          <h2 className="card-h">Rewards unavailable right now</h2>
          <p className="muted">Could not reach Solana RPC to read rewards state. Trading still works.</p>
          <p className="muted small">{state.message}</p>
          <button className="btn" onClick={() => void reload()}>Try again</button>
        </section>
      </>
    );
  }

  return (
    <>
      {swapBar}
      <div className="grid2">
        <YoursCard data={state.data} onReload={reload} />
        <VaultCard data={state.data} />
        <StakingCard data={state.data} onReload={reload} />
        <ProtocolCard data={state.data} />
      </div>
    </>
  );
}
