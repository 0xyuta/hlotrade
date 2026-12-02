import { createSolanaRpc } from "@solana/kit";
import { useState } from "react";
import { useConfig } from "../../config/context";
import { useAccount } from "../../phoenix/AccountProvider";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { depositUsdcToPhoenix, withdrawUsdcFromPhoenix } from "../../phoenix/trade";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { confirmSignature, friendlySolanaError } from "../../wallet/tx";
import { fmtUsd } from "../format";

/** Native Solana USDC Deposit & Withdraw modal (plus 1-click Devnet test-USDC faucet on Devnet). */
export function TransferModal({ dir, onClose }: { dir: "deposit" | "withdraw"; onClose(): void }) {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const { client } = usePhoenix();
  const account = useAccount();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  if (session.kind !== "wallet") {
    return <p className="muted">Connect a Solana wallet to {dir} USDC.</p>;
  }

  const isDevnet = cfg.cluster === "devnet";

  const claimDevnetFaucet = async () => {
    if (faucetBusy) return;
    setFaucetBusy(true);
    setMsg(null);
    try {
      const rpc = createSolanaRpc(cfg.solanaRpc);
      const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          wallet: session.address,
          blockhash: bh.blockhash,
          lastValidBlockHeight: bh.lastValidBlockHeight.toString(),
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        amount?: number;
        signature?: string;
        broadcast?: boolean;
        transaction?: string;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.signature) {
        throw new Error(body.error ?? `Faucet returned HTTP ${res.status}`);
      }
      if (!body.broadcast && body.transaction) {
        await rpc.sendTransaction(body.transaction as never, { encoding: "base64", preflightCommitment: "confirmed" }).send();
        await confirmSignature(rpc, body.signature, body.transaction);
      }
      setMsg({
        ok: true,
        text: `Minted ${fmtUsd(body.amount ?? 1000, 0)} Devnet test-USDC to your wallet.`,
        sig: body.signature,
      });
      account.refresh();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not claim Devnet test-USDC." });
    } finally {
      setFaucetBusy(false);
    }
  };

  if (isDevnet && dir === "deposit") {
    return (
      <div className="transfer-body">
        <div className="stat">
          <span className="k">Wallet Devnet USDC</span>
          <span className="v">${fmtUsd(account.walletUsdc)}</span>
        </div>
        <div className="stat">
          <span className="k">Wallet Devnet SOL</span>
          <span className="v">{account.walletSol.toFixed(4)} SOL</span>
        </div>
        <p className="note" style={{ marginTop: 12 }}>
          On Solana Devnet, your wallet&apos;s Devnet test-USDC balance is used directly for signed demo orders and swaps—no mainnet funds required.
        </p>
        {account.walletSol < 0.01 && (
          <p className="warn" style={{ marginTop: 8 }}>
            You need a small amount of Devnet SOL for transaction fees. Get free Devnet SOL at{" "}
            <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>.
          </p>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary wide" disabled={faucetBusy} onClick={() => void claimDevnetFaucet()}>
            {faucetBusy ? "Minting Devnet USDC…" : "Get 1,000 Devnet USDC"}
          </button>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        {msg && (
          <p className={msg.ok ? "note small" : "error small"} style={{ marginTop: 10 }}>
            {msg.text}{" "}
            {msg.sig && <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">Solscan ↗</a>}
          </p>
        )}
      </div>
    );
  }

  if (dir === "withdraw" && !cfg.withdrawEnabled) {
    return <p className="muted">Withdrawals are not needed on Devnet—your test-USDC stays directly in your Solana wallet.</p>;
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
          {msg.sig && <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">Solscan ↗</a>}
        </p>
      )}
    </div>
  );
}
