import { useState } from "react";
import { useSession } from "../wallet/session";
import { AccountMenu } from "./AccountMenu";

export function WalletButton({ onTransfer }: { onTransfer?(d: "deposit" | "withdraw"): void }) {
  const { session, wallets, connecting, connect, error } = useSession();
  const [open, setOpen] = useState(false);

  if (session.kind === "wallet") return <AccountMenu onTransfer={onTransfer} />;

  return (
    <div className="menu-anchor">
      <button className="btn primary" disabled={connecting} onClick={() => setOpen(!open)}>
        {connecting ? "Connecting…" : "Connect"}
      </button>
      {open && (
        <div className="menu">
          {wallets.length === 0 ? (
            <p className="muted small">No Solana wallet detected. Install Solflare, Phantom, or Backpack, then reload.</p>
          ) : (
            wallets.map((w) => (
              <button
                key={w.name}
                className="menu-item row"
                onClick={() => {
                  setOpen(false);
                  void connect(w);
                }}
              >
                {w.icon && <img src={w.icon} alt="" width={20} height={20} />} {w.name}
              </button>
            ))
          )}
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </div>
  );
}
