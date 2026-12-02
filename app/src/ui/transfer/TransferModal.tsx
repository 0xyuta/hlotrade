import { useState } from "react";
import { useConfig } from "../../config/context";
import { useAccount } from "../../phoenix/AccountProvider";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { depositUsdcToPhoenix, withdrawUsdcFromPhoenix } from "../../phoenix/trade";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { fmtUsd } from "../format";

/** Native Solana USDC Deposit & Withdraw modal for Phoenix cross-margin collateral. */
export function TransferModal({ dir, onClose }: { dir: "deposit" | "withdraw"; onClose(): void }) {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const { client } = usePhoenix();
  const account = useAccount();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  if (session.kind !== "wallet") {
    return <p className="muted">Connect a Solana wallet to {dir} USDC.</p>;
  }

  if (dir === "withdraw" && !cfg.withdrawEnabled) {
    return <p className="muted">Withdrawals are temporarily disabled on this build.</p>;
  }

  if (account.status === "not_onboarded") {
    return (
      <div>
        <p className="muted">Activate your trading account first before depositing USDC.</p>
        <button
          className="btn primary wide"
          disabled={account.onboarding}
          onClick={async () => {
            const res = await account.onboard();
            setMsg(res);
          }}
        >
          {account.onboarding ? "Confirm in your wallet…" : "Activate trading account"}
        </button>
        {msg && <p className={msg.ok ? "note small" : "error small"}>{msg.text}</p>}
      </div>
    );
  }

  const maxAvail = dir === "deposit" ? account.walletUsdc : account.phoenixUsdc;
  const parsed = Number(amount);
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= maxAvail + 1e-6 && (dir === "deposit" || parsed > 0.5);

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const sig =
        dir === "deposit"
          ? await depositUsdcToPhoenix({ client, sendIxs, authority: session.address, amountUsdc: parsed })
          : await withdrawUsdcFromPhoenix({ client, sendIxs, authority: session.address, amountUsdc: parsed });
      setMsg({
        ok: true,
        text: dir === "deposit" ? `Deposited $${fmtUsd(parsed)} USDC.` : `Withdrew $${fmtUsd(parsed)} USDC.`,
        sig,
      });
      setAmount("");
      account.refresh();
    } catch (e) {
      setMsg({ ok: false, text: friendlySolanaError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="transfer-body">
      <div className="stat">
        <span className="k">{dir === "deposit" ? "Wallet USDC" : "Available collateral"}</span>
        <span className="v">${fmtUsd(maxAvail)}</span>
      </div>
      <div className="stat">
        <span className="k">Wallet SOL</span>
        <span className="v">{account.walletSol.toFixed(4)} SOL</span>
      </div>

      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="xfer-amt">Amount (USDC)</label>
        <input id="xfer-amt" className="input" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <div className="row" style={{ marginTop: 6 }}>
          {[0.25, 0.5, 1].map((pct) => (
            <button
              key={pct}
              type="button"
              className="btn small"
              disabled={maxAvail <= 0}
              onClick={() => setAmount((Math.floor(maxAvail * pct * 100) / 100).toFixed(2))}
            >
              {pct === 1 ? "Max" : `${pct * 100}%`}
            </button>
          ))}
        </div>
      </div>

      {dir === "withdraw" && <p className="muted small">Network withdrawal fee: 0.50 USDC.</p>}

      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary wide" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? "Confirm in wallet…" : dir === "deposit" ? "Deposit USDC" : "Withdraw USDC"}
        </button>
        <button className="btn" onClick={onClose}>Close</button>
      </div>

      {msg && (
        <p className={msg.ok ? "note small" : "error small"} style={{ marginTop: 10 }}>
          {msg.text}{" "}
          {msg.sig && <a href={`https://solscan.io/tx/${msg.sig}`} target="_blank" rel="noreferrer">Solscan ↗</a>}
        </p>
      )}
    </div>
  );
}
