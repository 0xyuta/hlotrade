import { useState } from "react";
import { useConfig } from "../../config/context";
import { useAccount } from "../../phoenix/AccountProvider";
import { useSession } from "../../wallet/session";
import { requestTransfer } from "../TopBar";

/**
 * Guardrail #1: Clean 3-state Phoenix onboarding gate:
 * (a) disconnected -> connect Solana wallet
 * (b) not_onboarded -> 1-step registration via build-register-ixs / send-register-ixs
 * (c) needs_collateral -> direct route to native Solana USDC Deposit modal
 * (d) ready -> handled by OrderForm's trade submit button
 */
export function EnableGate() {
  const cfg = useConfig();
  const { session } = useSession();
  const account = useAccount();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  if (session.kind === "none") {
    return <p className="muted small">Connect Solflare, Phantom, or Backpack to trade and earn HLO rewards.</p>;
  }

  if (account.status === "loading") {
    return <button className="btn wide" disabled>Checking trading account…</button>;
  }

  if (account.status === "not_onboarded") {
    return (
      <>
        <button
          className="btn primary wide"
          disabled={account.onboarding}
          onClick={async () => {
            setNote(null);
            setNote(await account.onboard());
          }}
        >
          {account.onboarding ? "Confirm in your wallet…" : "Activate trading account"}
        </button>
        <p className="muted small" style={{ marginTop: 6 }}>
          One-time on-chain trader account registration (~0.0115 SOL refundable rent).
        </p>
        {note && <p className={note.ok ? "note small" : "error small"}>{note.text}</p>}
      </>
    );
  }

  if (account.status === "needs_collateral") {
    const isDevnet = cfg.cluster === "devnet";
    return (
      <>
        <button className="btn primary wide" onClick={() => requestTransfer("deposit")}>
          {isDevnet ? "Get Devnet USDC to trade" : "Deposit USDC to trade"}
        </button>
        <p className="muted small" style={{ marginTop: 6 }}>
          {isDevnet
            ? "Claim 1,000 free Devnet test-USDC in one click to place live signed Devnet trades and accrue HLO rewards."
            : "Your trading account is active. Deposit Solana USDC to open positions and accrue HLO rewards."}
        </p>
      </>
    );
  }

  return null;
}
