import { Suspense, useCallback, useEffect, useState } from "react";
import { ConfigProvider } from "./config/context";
import type { AppConfig } from "./config/validate";
import { PhoenixProvider } from "./phoenix/PhoenixProvider";
import { BetDetailScreen } from "./ui/bets/BetDetailScreen";
import { BetsScreen, type BetFilter } from "./ui/bets/BetsScreen";
import { CreateBetModal } from "./ui/bets/CreateBetModal";
import { FaucetModal } from "./ui/bets/FaucetModal";
import { BottomNav } from "./ui/BottomNav";
import { ErrorBoundary, useRetryableLazy } from "./ui/ErrorBoundary";
import { Footer } from "./ui/Footer";
import { Loading } from "./ui/Loading";
import { Modal } from "./ui/Modal";
import { MoreScreen } from "./ui/MoreScreen";
import { BUY_HLO_EVENT, TopBar } from "./ui/TopBar";
import { useNarrow } from "./ui/useNarrow";
import { SessionProvider } from "./wallet/session";

const loadRewards = () => import("./ui/rewards/RewardsScreen").then((m) => ({ default: m.RewardsScreen }));
const loadExplore = () => import("./ui/explore/ExploreScreen").then((m) => ({ default: m.ExploreScreen }));
const loadTokenomics = () => import("./ui/tokenomics/TokenomicsScreen").then((m) => ({ default: m.TokenomicsScreen }));
const loadSwap = () => import("./ui/swap/SwapScreen").then((m) => ({ default: m.SwapScreen }));

export type Tab = "bets" | "rewards" | "explore" | "tokenomics" | "more";

const LAZY_TABS = ["rewards", "explore", "tokenomics"] as const;
type LazyTab = (typeof LAZY_TABS)[number];
const isLazy = (t: Tab): t is LazyTab => (LAZY_TABS as readonly Tab[]).includes(t);

const BET_PATH_RE = /^\/(?:predict|bet)\/([1-9]\d{0,17})\/?$/;

function parseRoute(pathname: string): { tab: Tab; betId: bigint | null; openSwap: boolean } {
  const m = BET_PATH_RE.exec(pathname);
  if (m) return { tab: "bets", betId: BigInt(m[1]), openSwap: false };
  if (pathname === "/rewards") return { tab: "rewards", betId: null, openSwap: false };
  if (pathname === "/explore") return { tab: "explore", betId: null, openSwap: false };
  if (pathname === "/tokenomics") return { tab: "tokenomics", betId: null, openSwap: false };
  if (pathname === "/swap") return { tab: "rewards", betId: null, openSwap: true };
  return { tab: "bets", betId: null, openSwap: false };
}

function pathForTab(tab: Tab): string {
  if (tab === "bets" || tab === "more") return "/";
  return `/${tab}`;
}

export function App({ config }: { config: AppConfig }) {
  const narrow = useNarrow();
  const initial = parseRoute(window.location.pathname);

  const [picked, setPicked] = useState<Tab>(initial.tab);
  const [activeBetId, setActiveBetId] = useState<bigint | null>(initial.betId);
  const [betsFilter, setBetsFilter] = useState<BetFilter>("open");
  const [swapOpen, setSwapOpen] = useState(initial.openSwap);
  const [createOpen, setCreateOpen] = useState(false);
  const [faucetOpen, setFaucetOpen] = useState(false);

  const tab: Tab = !narrow && picked === "more" ? "bets" : picked;

  const navigateTab = useCallback((next: Tab, filter?: BetFilter) => {
    setActiveBetId(null);
    setPicked(next);
    if (filter) setBetsFilter(filter);
    const targetPath = pathForTab(next);
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, "", targetPath);
    }
  }, []);

  const openBet = useCallback((betId: bigint) => {
    setPicked("bets");
    setActiveBetId(betId);
    const targetPath = `/predict/${betId.toString()}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, "", targetPath);
    }
  }, []);

  useEffect(() => {
    const onPop = () => {
      const r = parseRoute(window.location.pathname);
      setPicked(r.tab);
      setActiveBetId(r.betId);
      if (r.openSwap) setSwapOpen(true);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const onBuy = () => setSwapOpen(true);
    window.addEventListener(BUY_HLO_EVENT, onBuy);
    return () => window.removeEventListener(BUY_HLO_EVENT, onBuy);
  }, []);

  const [RewardsScreen, retryRewards] = useRetryableLazy(loadRewards);
  const [ExploreScreen, retryExplore] = useRetryableLazy(loadExplore);
  const [TokenomicsScreen, retryTokenomics] = useRetryableLazy(loadTokenomics);
  const [SwapScreen, retrySwap] = useRetryableLazy(loadSwap);

  const closeSwap = () => setSwapOpen(false);
  const retry =
    tab === "rewards"
      ? retryRewards
      : tab === "explore"
        ? retryExplore
        : tab === "tokenomics"
          ? retryTokenomics
          : undefined;

  return (
    <ConfigProvider value={config}>
      <SessionProvider>
        <PhoenixProvider>
          <div className={`app ${narrow ? "has-bottom-nav" : ""}`}>
            <TopBar
              tab={tab}
              onTab={(t) => navigateTab(t)}
              onOpenSwap={() => setSwapOpen(true)}
              onOpenFaucet={() => setFaucetOpen(true)}
            />
            <main className="main">
              <ErrorBoundary
                key={activeBetId !== null ? `bet-${activeBetId.toString()}` : tab}
                scope="screen"
                network={config.network}
                onRetry={retry}
              >
                {activeBetId !== null ? (
                  <BetDetailScreen betId={activeBetId} onBack={() => navigateTab("bets")} />
                ) : tab === "more" ? (
                  <MoreScreen
                    onTab={(t) => navigateTab(t)}
                    onOpenSwap={() => setSwapOpen(true)}
                    onOpenFaucet={() => setFaucetOpen(true)}
                  />
                ) : !isLazy(tab) ? (
                  <BetsScreen
                    initialFilter={betsFilter}
                    onOpenBet={openBet}
                    onStartCreate={() => setCreateOpen(true)}
                    onOpenFaucet={() => setFaucetOpen(true)}
                  />
                ) : (
                  <Suspense fallback={<Loading />}>
                    {tab === "rewards" ? (
                      <RewardsScreen />
                    ) : tab === "explore" ? (
                      <ExploreScreen onOpenBet={openBet} />
                    ) : (
                      <TokenomicsScreen />
                    )}
                  </Suspense>
                )}
              </ErrorBoundary>
            </main>
            <Footer />
            {narrow && (
              <BottomNav
                tab={tab}
                betsFilter={betsFilter}
                onTab={(t) => navigateTab(t, t === "bets" ? "open" : undefined)}
                onMyBets={() => navigateTab("bets", "mine")}
                onNewBet={() => setCreateOpen(true)}
              />
            )}
            {createOpen && (
              <CreateBetModal
                onClose={() => setCreateOpen(false)}
                onCreated={(betId) => {
                  setCreateOpen(false);
                  openBet(betId);
                }}
              />
            )}
            {faucetOpen && <FaucetModal onClose={() => setFaucetOpen(false)} />}
            {swapOpen && (
              <ErrorBoundary
                scope="screen"
                network={config.network}
                onRetry={retrySwap}
                frame={(body) => <Modal title="Swap HLO" onClose={closeSwap}>{body}</Modal>}
              >
                <Suspense fallback={<Modal title="Swap HLO" onClose={closeSwap}><Loading /></Modal>}>
                  <Modal title="Swap HLO" onClose={closeSwap}>
                    <SwapScreen />
                  </Modal>
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
        </PhoenixProvider>
      </SessionProvider>
    </ConfigProvider>
  );
}
