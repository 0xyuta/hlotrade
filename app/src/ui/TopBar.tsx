import { Suspense, useEffect, useState, type ReactNode } from "react";
import type { Tab } from "../App";
import { useConfig } from "../config/context";
import { useSession } from "../wallet/session";
import { ErrorBoundary, useRetryableLazy } from "./ErrorBoundary";
import { Loading } from "./Loading";
import { HaloLogo } from "./Logo";
import { Modal } from "./Modal";
import { useNarrow } from "./useNarrow";
import { WalletButton } from "./WalletButton";

const loadTransferModal = () => import("./transfer/TransferModal").then((m) => ({ default: m.TransferModal }));

export const BUY_HLO_EVENT = "hlo:buy-hlo";
export const OPEN_TRANSFER_EVENT = "hlo:open-transfer";

export function requestBuyHlo() {
  window.dispatchEvent(new CustomEvent(BUY_HLO_EVENT));
}

export function requestTransfer(dir: "deposit" | "withdraw") {
  window.dispatchEvent(new CustomEvent(OPEN_TRANSFER_EVENT, { detail: dir }));
}

const TABS: { tab: Tab; label: string }[] = [
  { tab: "trade", label: "Trade" },
  { tab: "rewards", label: "Rewards" },
  { tab: "explore", label: "Explore" },
  { tab: "bots", label: "Bots" },
  { tab: "tokenomics", label: "Tokenomics" },
];

export function TopBar({ tab, onTab }: { tab: Tab; onTab(t: Tab): void }) {
  const cfg = useConfig();
  const { session } = useSession();
  const narrow = useNarrow();
  const [transfer, setTransfer] = useState<"deposit" | "withdraw" | null>(null);
  const [TransferModal, retryTransfer] = useRetryableLazy(loadTransferModal);
  const closeTransfer = () => setTransfer(null);

  useEffect(() => {
    const onReq = (e: Event) => {
      const dir = (e as CustomEvent<"deposit" | "withdraw">).detail;
      if (dir === "deposit" || dir === "withdraw") setTransfer(dir);
    };
    window.addEventListener(OPEN_TRANSFER_EVENT, onReq);
    return () => window.removeEventListener(OPEN_TRANSFER_EVENT, onReq);
  }, []);

  const frame = (body: ReactNode) => (
    <Modal title={transfer === "withdraw" ? "Withdraw USDC" : "Deposit USDC"} onClose={closeTransfer}>
      {body}
    </Modal>
  );

  return (
    <header className="topbar">
      <a className="brand" href="/" aria-label="HLO">
        <HaloLogo size={28} />
        <span className="brand-name">HLO</span>
      </a>
      {!narrow && (
        <nav className="nav">
          {TABS.map((t) => (
            <button key={t.tab} className={`nav-btn ${tab === t.tab ? "on" : ""}`} onClick={() => onTab(t.tab)}>
              {t.label}
            </button>
          ))}
        </nav>
      )}
      {cfg.cluster !== "mainnet-beta" && (
        <span className="net-pill">{cfg.cluster === "devnet" ? "Devnet" : cfg.cluster}</span>
      )}
      <div className="topbar-actions">
        <button className="btn small primary with-icon" onClick={() => requestBuyHlo()}>
          <HaloLogo size={16} />
          Buy HLO
        </button>
        {session.kind === "wallet" && (
          <>
            <button className="btn small hide-narrow" onClick={() => setTransfer("deposit")}>Deposit</button>
            <button className="btn small hide-narrow" onClick={() => setTransfer("withdraw")}>Withdraw</button>
          </>
        )}
        <WalletButton onTransfer={setTransfer} />
      </div>
      {transfer && (
        <ErrorBoundary scope="screen" network={cfg.network} onRetry={retryTransfer} frame={frame}>
          <Suspense fallback={frame(<Loading />)}>
            <TransferModal dir={transfer} onClose={closeTransfer} />
          </Suspense>
        </ErrorBoundary>
      )}
    </header>
  );
}
