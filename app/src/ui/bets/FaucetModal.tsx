import { usePlayDollars } from "../../bets/useBets";
import { useConfig } from "../../config/context";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { fmtUsdc } from "../format";
import { Modal } from "../Modal";

export function FaucetModal({ onClose }: { onClose(): void }) {
  const cfg = useConfig();
  const { session, wallets, connect, connecting } = useSession();
  const user = session.kind === "wallet" ? session.address : null;
  const { balance, faucetBusy, faucetMsg, claimFreeDollars } = usePlayDollars(user);

  return (
    <Modal title="Free Play Dollars (Devnet Demo)" onClose={onClose}>
      <p className="card-sub" style={{ marginTop: 0 }}>
        Try creating or joining predictions with zero real money. We&apos;ll send $1,000 free Devnet play dollars straight to your Solana wallet.
      </p>

      {!user ? (
        <div className="faucet-box">
          <p style={{ margin: "0 0 10px", fontWeight: 600 }}>Connect a wallet to claim $1,000</p>
          {wallets.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              Install Solflare, Phantom, or Backpack (set to Devnet), then reload this page.
            </p>
          ) : (
            <div className="row wrap">
              {wallets.map((w) => (
                <button key={w.name} className="btn primary" disabled={connecting} onClick={() => void connect(w)}>
                  Connect {w.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="faucet-box">
          <div className="stat">
            <span className="k">Your current play balance</span>
            <span className="v">${fmtUsdc(balance)}</span>
          </div>
          <p className="muted small" style={{ margin: "6px 0 12px" }}>
            Make sure your wallet network is set to <strong>Solana Devnet</strong>.
          </p>
          <button
            type="button"
            className="btn primary wide"
            disabled={faucetBusy}
            onClick={() => void claimFreeDollars()}
          >
            {faucetBusy ? "Sending $1,000…" : "Get Free $1,000 Play Dollars"}
          </button>
        </div>
      )}

      {faucetMsg && (
        <p className={faucetMsg.kind === "ok" ? "success-box" : "error"} style={{ marginTop: 12, marginBottom: 0 }}>
          {faucetMsg.text}{" "}
          {faucetMsg.sig && (
            <a href={solscanUrl(cfg.cluster, "tx", faucetMsg.sig)} target="_blank" rel="noreferrer">
              View receipt
            </a>
          )}
        </p>
      )}
    </Modal>
  );
}
