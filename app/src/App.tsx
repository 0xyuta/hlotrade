import { Suspense, useEffect, useState } from "react";
import { ConfigProvider } from "./config/context";
import type { AppConfig } from "./config/validate";
import { AccountProvider } from "./phoenix/AccountProvider";
import { coinFromLink } from "./phoenix/categories";
import { PhoenixProvider } from "./phoenix/PhoenixProvider";
import { BottomNav } from "./ui/BottomNav";
import { ErrorBoundary, useRetryableLazy } from "./ui/ErrorBoundary";
import { Footer } from "./ui/Footer";
import { Loading } from "./ui/Loading";
import { Modal } from "./ui/Modal";
import { MoreScreen } from "./ui/MoreScreen";
import { BUY_HLO_EVENT, TopBar } from "./ui/TopBar";
import { TradeScreen, type TradeView } from "./ui/trade/TradeScreen";
import { useNarrow } from "./ui/useNarrow";
import { SessionProvider } from "./wallet/session";

const loadRewards = () => import("./ui/rewards/RewardsScreen").then((m) => ({ default: m.RewardsScreen }));
const loadExplore = () => import("./ui/explore/ExploreScreen").then((m) => ({ default: m.ExploreScreen }));
const loadBots = () => import("./ui/bots/BotsScreen").then((m) => ({ default: m.BotsScreen }));
const loadTokenomics = () => import("./ui/tokenomics/TokenomicsScreen").then((m) => ({ default: m.TokenomicsScreen }));
const loadSwap = () => import("./ui/swap/SwapScreen").then((m) => ({ default: m.SwapScreen }));

export type Tab = TradeView | "rewards" | "explore" | "bots" | "tokenomics" | "more";

const LAZY_TABS = ["rewards", "explore", "bots", "tokenomics"] as const;
type LazyTab = (typeof LAZY_TABS)[number];
const isLazy = (t: Tab): t is LazyTab => (LAZY_TABS as readonly Tab[]).includes(t);

export function App({ config }: { config: AppConfig }) {
  const narrow = useNarrow();
  const [linkCoin] = useState(() => coinFromLink(window.location.search));
  const [swapOpen, setSwapOpen] = useState(() => window.location.pathname === "/swap");
  const [picked, setTab] = useState<Tab>(
    window.location.pathname === "/bots"
      ? "bots"
      : window.location.pathname === "/swap"
        ? "rewards"
        : linkCoin || !narrow
          ? "trade"
          : "markets",
  );
  const tab: Tab = !narrow && (picked === "markets" || picked === "positions" || picked === "more") ? "trade" : picked;

  const lazy: Record<LazyTab, ReturnType<typeof useRetryableLazy>> = {
    rewards: useRetryableLazy(loadRewards),
    explore: useRetryableLazy(loadExplore),
    bots: useRetryableLazy(loadBots),
    tokenomics: useRetryableLazy(loadTokenomics),
  };
  const [SwapScreen, retrySwap] = useRetryableLazy(loadSwap);

  useEffect(() => {
    const onBuy = () => setSwapOpen(true);
    window.addEventListener(BUY_HLO_EVENT, onBuy);
    return () => window.removeEventListener(BUY_HLO_EVENT, onBuy);
  }, []);

  const closeSwap = () => setSwapOpen(false);
  const [LazyScreen, retry] = isLazy(tab) ? lazy[tab] : [null, undefined];

  return (
    <ConfigProvider value={config}>
      <SessionProvider>
        <PhoenixProvider>
          <AccountProvider>
            <div className={`app ${narrow ? "has-bottom-nav" : ""}`}>
              <TopBar tab={tab} onTab={setTab} />
              <main className="main">
                <ErrorBoundary key={isLazy(tab) || tab === "more" ? tab : "trade"} scope="screen" network={config.network} onRetry={retry}>
                  {tab === "more" ? (
                    <MoreScreen onTab={setTab} />
                  ) : LazyScreen === null ? (
                    <TradeScreen view={tab as TradeView} onView={setTab} linkCoin={linkCoin} />
                  ) : (
                    <Suspense fallback={<Loading />}>
                      <LazyScreen />
                    </Suspense>
                  )}
                </ErrorBoundary>
              </main>
              <Footer />
              {narrow && <BottomNav tab={tab} onTab={setTab} />}
              {swapOpen && (
                <ErrorBoundary
                  scope="screen"
                  network={config.network}
                  onRetry={retrySwap}
                  frame={(body) => <Modal title="Swap" onClose={closeSwap}>{body}</Modal>}
                >
                  <Suspense fallback={<Modal title="Swap" onClose={closeSwap}><Loading /></Modal>}>
                    <Modal title="Swap" onClose={closeSwap}>
                      <SwapScreen />
                    </Modal>
                  </Suspense>
                </ErrorBoundary>
              )}
            </div>
          </AccountProvider>
        </PhoenixProvider>
      </SessionProvider>
    </ConfigProvider>
  );
}
