import { useState } from "react";
import { useRewards } from "../../rewards/useRewards";
import { useSession } from "../../wallet/session";
import { fmtHlo } from "../format";
import { HaloLogo } from "../Logo";
import { Modal } from "../Modal";
import { requestBuyHlo } from "../TopBar";
import { StakingCard } from "./StakingCard";
import { VaultDetails } from "./VaultCard";
import { YoursCard } from "./YoursCard";

function fmtSpotApprox(microUsdc: bigint): string {
  const usd = Number(microUsdc) / 1_000_000;
  return `~$${usd.toFixed(3)}`;
}

/** Focused Rewards screen: 2 compact top tiles (The Vault + Swap HLO) and 2 balanced cards (Your HLO Rewards + Staking). */
export function RewardsScreen() {
  const { session } = useSession();
  const user = session.kind === "wallet" ? session.address : null;
  const { state, reload } = useRewards(user);
  const [vaultOpen, setVaultOpen] = useState(false);

  const ready = state.kind === "ready" ? state.data : null;
  const vaultAmount = ready?.latest ? BigInt(ready.latest.vault.amount) : null;
  const spotLabel = ready ? fmtSpotApprox(ready.spotPriceMicroUsdc) : "…";

  const topTiles = (
    <section className="rewards-tiles" aria-label="Vault and HLO swap shortcuts">
      <button
        type="button"
        className="card rewards-tile"
        disabled={!ready}
        onClick={() => setVaultOpen(true)}
      >
        <div className="rewards-tile-top">
          <span className="rewards-tile-label">The Vault</span>
          <span className="rewards-tile-link">Details ›</span>
        </div>
        <div className="rewards-tile-value">
          {vaultAmount !== null ? `${fmtHlo(vaultAmount, 2)} HLO` : "…"}
        </div>
      </button>

      <button
        type="button"
        className="card rewards-tile"
        onClick={() => requestBuyHlo()}
      >
        <div className="rewards-tile-top">
          <span className="rewards-tile-label with-logo">
            <HaloLogo size={18} />
            Swap HLO
          </span>
          <span className="rewards-tile-link">Swap ›</span>
        </div>
        <div className="rewards-tile-value">{spotLabel}</div>
      </button>
    </section>
  );

  if (state.kind === "loading") {
    return (
      <>
        {topTiles}
        <section className="card">
          <p className="muted" style={{ margin: 0 }}>Loading Solana rewards and staking state…</p>
        </section>
      </>
    );
  }

  if (state.kind === "error") {
    return (
      <>
        {topTiles}
        <section className="card">
          <h2 className="card-h">Rewards unavailable right now</h2>
          <p className="muted">Could not reach Solana RPC to read rewards state. Creating and joining predictions still works.</p>
          <p className="muted small">{state.message}</p>
          <button type="button" className="btn" onClick={() => void reload()}>Try again</button>
        </section>
      </>
    );
  }

  return (
    <>
      {topTiles}
      <div className="grid2">
        <YoursCard data={state.data} onReload={reload} />
        <StakingCard data={state.data} onReload={reload} />
      </div>
      {vaultOpen && (
        <Modal title="The Vault" onClose={() => setVaultOpen(false)}>
          <VaultDetails data={state.data} />
        </Modal>
      )}
    </>
  );
}
