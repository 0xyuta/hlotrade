import { address } from "@solana/kit";
import { useState } from "react";
import { useConfig } from "../../config/context";
import type { RewardsSnapshot } from "../../rewards/useRewards";
import {
  buildClaimStakingRewardsIxs,
  buildStakeIxs,
  buildUnstakeIxs,
  solscanUrl,
} from "../../solana/hloProgram";
import { parseTokenAmount } from "../../swap/client";
import { useSession } from "../../wallet/session";
import { friendlySolanaError, STAKE_CU } from "../../wallet/tx";
import { fmtHlo, formatUnits } from "../format";

export function StakingCard({ data, onReload }: { data: RewardsSnapshot; onReload(): Promise<void> }) {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const [mode, setMode] = useState<"stake" | "unstake">("stake");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; sig?: string } | null>(null);

  const user = session.kind === "wallet" ? session.address : null;
  const config = data.chain.config;
  const staked = data.chain.userStake?.staked ?? 0n;
  const walletHlo = data.chain.hloBalance;
  const pending = data.pendingStakingRewards;
  const maxUnits = mode === "stake" ? walletHlo : staked;
  const parsed = parseTokenAmount(amount, 9);
  const canSubmit = Boolean(user && config && parsed && parsed > 0n && parsed <= maxUnits && !busy);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !parsed || !canSubmit) return;
    setBusy(true);
    setMsg(null);
    try {
      const ixs =
        mode === "stake"
          ? await buildStakeIxs({
              user: address(user),
              amount: parsed,
              programId: address(cfg.programId),
              hloMint: address(cfg.hloMint),
            })
          : await buildUnstakeIxs({
              user: address(user),
              amount: parsed,
              programId: address(cfg.programId),
              hloMint: address(cfg.hloMint),
              hloAtaExists: data.chain.hloAtaExists,
            });
      const sig = await sendIxs(ixs, { computeUnits: STAKE_CU });
      setAmount("");
      setMsg({
        kind: "ok",
        text: mode === "stake" ? `Staked ${fmtHlo(parsed, 4)} HLO.` : `Unstaked ${fmtHlo(parsed, 4)} HLO.`,
        sig,
      });
      await onReload();
    } catch (err) {
      setMsg({ kind: "err", text: friendlySolanaError(err) });
    } finally {
      setBusy(false);
    }
  }

  async function onClaimStaking() {
    if (!user || pending <= 0n || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const ixs = await buildClaimStakingRewardsIxs({
        user: address(user),
        programId: address(cfg.programId),
        hloMint: address(cfg.hloMint),
        hloAtaExists: data.chain.hloAtaExists,
      });
      const sig = await sendIxs(ixs, { computeUnits: STAKE_CU });
      setMsg({ kind: "ok", text: `Claimed ${fmtHlo(pending, 4)} HLO staking rewards.`, sig });
      await onReload();
    } catch (err) {
      setMsg({ kind: "err", text: friendlySolanaError(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="row between" style={{ marginBottom: 8 }}>
        <h2 className="card-h" style={{ margin: 0 }}>Staking</h2>
        <span className="pill pill-plain">No lock</span>
      </div>
      <p className="card-sub">
        10% of hourly HLO buybacks enters the staking reward vault and drips smoothly over 24 hours across active stakers. Unstake any time.
      </p>

      <div className="stat">
        <span className="k">Total HLO staked</span>
        <span className="v">{fmtHlo(config?.totalStaked ?? 0n, 2)} HLO</span>
      </div>
      <div className="stat">
        <span className="k">24h tail-drip queue</span>
        <span className="v">{fmtHlo(config?.undrippedRewards ?? 0n, 4)} HLO</span>
      </div>
      {user && (
        <>
          <div className="stat">
            <span className="k">Your staked HLO</span>
            <span className="v">{fmtHlo(staked, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Claimable staking rewards</span>
            <span className="v up">{fmtHlo(pending, 4)} HLO</span>
          </div>
        </>
      )}

      {!user ? (
        <p className="note" style={{ marginTop: 10 }}>Connect your Solana wallet to stake HLO or claim staking rewards.</p>
      ) : !data.chain.initialized ? (
        <p className="note" style={{ marginTop: 10 }}>Staking activates once the HLO Solana program is initialized.</p>
      ) : (
        <>
          <div className="seg" style={{ marginTop: 12, marginBottom: 10 }}>
            <button type="button" className={mode === "stake" ? "on" : ""} onClick={() => { setMode("stake"); setAmount(""); setMsg(null); }}>
              Stake
            </button>
            <button type="button" className={mode === "unstake" ? "on" : ""} onClick={() => { setMode("unstake"); setAmount(""); setMsg(null); }}>
              Unstake
            </button>
          </div>

          <form onSubmit={(e) => void onSubmit(e)}>
            <div className="field">
              <div className="row between">
                <label htmlFor="stake-amt">Amount (HLO)</label>
                <button
                  type="button"
                  className="btn small"
                  disabled={maxUnits <= 0n}
                  onClick={() => setAmount(formatUnits(maxUnits, 9))}
                >
                  Max {fmtHlo(maxUnits, 2)}
                </button>
              </div>
              <input
                id="stake-amt"
                className="input"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>

            <div className="row wrap">
              <button type="submit" className="btn primary" style={{ flex: 1 }} disabled={!canSubmit}>
                {busy ? "Sending…" : mode === "stake" ? "Stake HLO" : "Unstake HLO"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || pending <= 0n}
                onClick={() => void onClaimStaking()}
              >
                Claim {fmtHlo(pending, 4)}
              </button>
            </div>
          </form>

          {msg && (
            <p className={msg.kind === "ok" ? "success-box" : "error"} style={{ marginTop: 10 }}>
              {msg.text}{" "}
              {msg.sig && (
                <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">
                  View on Solscan
                </a>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
