import { useEffect, useRef, useState } from "react";
import { useAccount } from "../phoenix/AccountProvider";
import { useSession } from "../wallet/session";
import { Avatar } from "./Avatar";
import { fmtUsd, shortAddr } from "./format";

function avatarIdFor(addr: string): number {
  let h = 0;
  for (let i = 0; i < addr.length; i++) h = (h * 31 + addr.charCodeAt(i)) >>> 0;
  return h % 8;
}

export function AccountMenu({ onTransfer }: { onTransfer?(d: "deposit" | "withdraw"): void }) {
  const { session, disconnect } = useSession();
  const account = useAccount();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  if (session.kind !== "wallet") return null;
  const addr = session.address;
  const avatarId = avatarIdFor(addr);

  const copy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(addr).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => undefined,
    );
  };

  return (
    <div className="menu-anchor" ref={anchor}>
      <button className="btn row" onClick={() => setOpen(!open)} aria-label="Account" aria-expanded={open}>
        <Avatar id={avatarId} size={22} />
        <span className="mono small">{shortAddr(addr)}</span>
      </button>
      {open && (
        <div className="menu">
          <div className="row between">
            <div className="row">
              <Avatar id={avatarId} size={34} />
              <div>
                <div>{session.walletName}</div>
                <div className="mono small muted">{shortAddr(addr)}</div>
              </div>
            </div>
            <div className="row">
              <button className="btn small" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
              <button className="btn small" onClick={() => { setOpen(false); disconnect(); }}>Disconnect</button>
            </div>
          </div>

          <hr />
          <div className="stat"><span className="k">Trading collateral</span><span className="v">${fmtUsd(account.phoenixUsdc)}</span></div>
          <div className="stat"><span className="k">Wallet USDC</span><span className="v">${fmtUsd(account.walletUsdc)}</span></div>
          <div className="stat"><span className="k">Wallet SOL</span><span className="v">{account.walletSol.toFixed(4)} SOL</span></div>

          {onTransfer && (
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn small primary" onClick={() => { setOpen(false); onTransfer("deposit"); }}>Deposit</button>
              <button className="btn small" onClick={() => { setOpen(false); onTransfer("withdraw"); }}>Withdraw</button>
            </div>
          )}

          <div className="small muted" style={{ marginTop: 10 }}>
            <a href={`https://solscan.io/account/${addr}`} target="_blank" rel="noreferrer">View on Solscan ↗</a>
          </div>
        </div>
      )}
    </div>
  );
}
