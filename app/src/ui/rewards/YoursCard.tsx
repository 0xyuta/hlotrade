import { address } from "@solana/kit";
import { useState } from "react";
import { useConfig } from "../../config/context";
import type { RewardsSnapshot } from "../../rewards/useRewards";
import { buildClaimIxs, solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { CLAIM_CU, friendlySolanaError } from "../../wallet/tx";
import { fmtFeeUnits, fmtHlo } from "../format";

export function YoursCard({ data, onReload }: { data: RewardsSnapshot; onReload(): Promise<void> }) {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; sig?: string } | null>(null);

  const user = session.kind === "wallet" ? session.address : null;
  const y = data.yours;
  const config = data.chain.config;

  async function onClaim() {
    if (!user || !y || !y.canClaim) return;
    setBusy(true);
    setMsg(null);
    try {
      const ixs = await buildClaimIxs({
        user: address(user),
        entitlement: y.entitlement,
        proof: y.proof,
        programId: address(cfg.programId),
        hloMint: address(cfg.hloMint),
        hloAtaExists: data.chain.hloAtaExists,
      });
      const sig = await sendIxs(ixs, { computeUnits: CLAIM_CU });
      setMsg({ kind: "ok", text: `Claimed ${fmtHlo(y.paid, 4)} HLO to your wallet.`, sig });
      await onReload();
    } catch (e) {
      setMsg({ kind: "err", text: friendlySolanaError(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="row between" style={{ marginBottom: 8 }}>
        <h2 className="card-h" style={{ margin: 0 }}>Your rewards</h2>
        {y && y.proofMatchesChain && y.grossClaimable > 0n && (
          <span className="pill pill-good">Proof verified</span>
        )}
      </div>
      <p className="card-sub">
        Every active trading minute emits 1.0 HLO across traders in proportion to counted fees. Claiming mints 90% to your wallet and leaves 10% refining for remaining unclaimed holders.
      </p>

      {!user ? (
        <p className="note">Connect your Solana wallet to check your unclaimed HLO rewards and claim on-chain.</p>
      ) : !data.chain.initialized ? (
        <p className="note">The HLO Solana program has not been initialized on this cluster yet.</p>
      ) : (
        <>
          <div style={{ margin: "10px 0 12px" }}>
            <div className="muted small">Unclaimed (gross)</div>
            <div className="big">{fmtHlo(y?.grossClaimable ?? 0n, 4)} HLO</div>
          </div>

          <div className="stat">
            <span className="k">You receive (90%)</span>
            <span className="v up">{fmtHlo(y?.paid ?? 0n, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Refining (10% to unclaimed holders)</span>
            <span className="v">{fmtHlo(y?.refined ?? 0n, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Wallet HLO balance</span>
            <span className="v">{fmtHlo(data.chain.hloBalance, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">Already claimed (gross)</span>
            <span className="v">{fmtHlo(y?.claimed ?? 0n, 4)} HLO</span>
          </div>
          <div className="stat">
            <span className="k">From trading / vault / refining</span>
            <span className="v">
              {fmtHlo(y?.mined ?? 0n, 2)} / {fmtHlo(y?.fromVault ?? 0n, 2)} / {fmtHlo(y?.refinedEarned ?? 0n, 2)}
            </span>
          </div>
          <div className="stat">
            <span className="k">Counted fees</span>
            <span className="v">${fmtFeeUnits(y?.fees ?? 0n)}</span>
          </div>

          {config?.paused && (
            <p className="warn" style={{ marginTop: 10 }}>Claims are currently paused on-chain.</p>
          )}
          {y && y.grossClaimable > 0n && !y.rootSynced && (
            <p className="note" style={{ marginTop: 10 }}>
              A new checkpoint is publishing. Refresh in a moment once the proof file matches the latest on-chain root.
            </p>
          )}
          {y && y.grossClaimable > 0n && y.rootSynced && !y.proofMatchesChain && (
            <p className="error" style={{ marginTop: 10 }}>
              Local Merkle proof check failed against the on-chain root. Claiming is blocked for safety.
            </p>
          )}

          <div style={{ marginTop: 12 }}>
            <button
              className="btn primary wide"
              disabled={busy || !y?.canClaim}
              onClick={() => void onClaim()}
            >
              {busy
                ? "Claiming…"
                : y && y.canClaim
                  ? `Claim ${fmtHlo(y.paid, 4)} HLO (90%)`
                  : "Nothing to claim yet"}
            </button>
          </div>

          {msg && (
            <p className={msg.kind === "ok" ? "note" : "error"} style={{ marginTop: 10 }}>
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
