import { useEffect, useRef, useState } from "react";
import { usePlayDollars } from "../bets/useBets";
import { useConfig } from "../config/context";
import { solscanUrl } from "../solana/hloProgram";
import { useSession } from "../wallet/session";
import { Avatar } from "./Avatar";
import { fmtUsdc, shortAddr } from "./format";

function avatarIdFor(addr: string): number {
  let h = 0;
  for (let i = 0; i < addr.length; i++) h = (h * 31 + addr.charCodeAt(i)) >>> 0;
  return h % 8;
}

export function AccountMenu({ onOpenFaucet }: { onOpenFaucet?(): void }) {
  const cfg = useConfig();
  const { session, disconnect } = useSession();
  const addr = session.kind === "wallet" ? session.address : null;
  const { balance } = usePlayDollars(addr);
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

  if (session.kind !== "wallet" || !addr) return null;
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
      <button type="button" className="btn small row" onClick={() => setOpen(!open)} aria-label="Account" aria-expanded={open}>
        <Avatar id={avatarId} size={20} />
        <span className="mono small">{shortAddr(addr)}</span>
      </button>
      {open && (
        <div className="menu">
          <div className="row between">
            <div className="row">
              <Avatar id={avatarId} size={34} />
              <div>
                <div style={{ fontWeight: 600 }}>{session.walletName}</div>
                <div className="mono small muted">{shortAddr(addr)}</div>
              </div>
            </div>
            <div className="row">
              <button type="button" className="btn small" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
              <button type="button" className="btn small" onClick={() => { setOpen(false); disconnect(); }}>Disconnect</button>
            </div>
          </div>

          <hr />
          <div className="stat">
            <span className="k">{cfg.cluster === "devnet" ? "Play dollars" : "Wallet USDC"}</span>
            <span className="v">${fmtUsdc(balance)}</span>
          </div>

          {cfg.cluster === "devnet" && onOpenFaucet && (
            <button
              type="button"
              className="btn small primary wide"
              style={{ marginTop: 10 }}
              onClick={() => {
                setOpen(false);
                onOpenFaucet();
              }}
            >
              Get Free $1,000 Play Dollars
            </button>
          )}

          <div className="small muted" style={{ marginTop: 10 }}>
            <a href={solscanUrl(cfg.cluster, "account", addr)} target="_blank" rel="noreferrer">
              View wallet on Solscan
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
