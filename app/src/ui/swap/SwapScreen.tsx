import { useCallback, useEffect, useState } from "react";
import { address } from "@solana/kit";
import { useConfig } from "../../config/context";
import { fetchHloOnChainState, solscanUrl } from "../../solana/hloProgram";
import {
  computeHloSpotPriceMicroUsdc,
  executeSwap,
  parseSlippageBps,
  parseTokenAmount,
  quoteSwap,
  readRaydiumPoolReserves,
  type BrowserSwapQuote,
  type SwapSide,
} from "../../swap/client";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { CoinIcon } from "../CoinIcon";
import { fmtHlo, fmtUsdc, formatUnits } from "../format";
import { HaloLogo } from "../Logo";
import { BUY_HLO_EVENT } from "../TopBar";

const SLIPPAGE_PRESETS = ["0.5", "1", "3"] as const;

function TokenLabel({ symbol }: { symbol: "HLO" | "USDC" }) {
  return (
    <span className="swap-token">
      {symbol === "HLO" ? <HaloLogo size={20} /> : <CoinIcon coin="USDC" size={20} />}
      {symbol}
    </span>
  );
}

/**
 * Swap popup body: buy HLO with USDC or sell HLO back to USDC.
 * Routes via Worker-proxied Jupiter (`/api/jup/*`) with automatic direct Raydium CPMM fallback.
 */
export function SwapScreen() {
  const cfg = useConfig();
  const { session } = useSession();
  const user = session.kind === "wallet" ? session.address : null;

  const [side, setSide] = useState<SwapSide>("buy");
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState("1");
  const [balances, setBalances] = useState<{
    usdc: bigint;
    hlo: bigint;
    usdcAtaExists: boolean;
    hloAtaExists: boolean;
  }>({ usdc: 0n, hlo: 0n, usdcAtaExists: false, hloAtaExists: false });

  const [quoteState, setQuoteState] = useState<
    | { kind: "idle" }
    | { kind: "quoting" }
    | { kind: "quote"; quote: BrowserSwapQuote }
    | { kind: "unavailable"; reason: string }
  >({ kind: "idle" });

  const [busy, setBusy] = useState(false);
  const [spotMicro, setSpotMicro] = useState<bigint | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; sig?: string } | null>(null);

  useEffect(() => {
    if (!cfg.raydiumPool) return;
    let alive = true;
    void readRaydiumPoolReserves(
      cfg.solanaRpc,
      cfg.raydiumPool,
      address(cfg.usdcMint),
      address(cfg.hloMint),
    )
      .then((res) => {
        if (!alive) return;
        if (res.inputReserve > 0n && res.outputReserve > 0n) {
          setSpotMicro(computeHloSpotPriceMicroUsdc(res.inputReserve, res.outputReserve));
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cfg.solanaRpc, cfg.raydiumPool, cfg.usdcMint, cfg.hloMint]);

  const loadBalances = useCallback(async () => {
    if (!user) return;
    try {
      const s = await fetchHloOnChainState({
        rpcUrl: cfg.solanaRpc,
        programId: cfg.programId,
        hloMint: cfg.hloMint,
        usdcMint: cfg.usdcMint,
        user,
      });
      setBalances({
        usdc: s.usdcBalance,
        hlo: s.hloBalance,
        usdcAtaExists: s.usdcAtaExists,
        hloAtaExists: s.hloAtaExists,
      });
    } catch {
      // keep previous balances
    }
  }, [cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint, user]);

  useEffect(() => {
    void loadBalances();
  }, [loadBalances]);

  useEffect(() => {
    const onBuy = () => {
      setSide("buy");
      setAmount("");
      setMsg(null);
    };
    window.addEventListener(BUY_HLO_EVENT, onBuy);
    return () => window.removeEventListener(BUY_HLO_EVENT, onBuy);
  }, []);

  const inDecimals = side === "buy" ? 6 : 9;
  const outSymbol = side === "buy" ? "HLO" : "USDC";
  const inSymbol = side === "buy" ? "USDC" : "HLO";
  const inBalance = side === "buy" ? balances.usdc : balances.hlo;
  const parsedAmount = parseTokenAmount(amount, inDecimals);
  const slippageBps = parseSlippageBps(slip);

  useEffect(() => {
    if (!parsedAmount || !slippageBps) {
      setQuoteState({ kind: "idle" });
      return;
    }
    let alive = true;
    setQuoteState({ kind: "quoting" });
    const timer = setTimeout(() => {
      void quoteSwap({
        config: cfg,
        side,
        amountIn: parsedAmount,
        slippageBps,
      }).then((res) => {
        if (!alive) return;
        if (res.kind === "quote") setQuoteState({ kind: "quote", quote: res.quote });
        else setQuoteState({ kind: "unavailable", reason: res.reason });
      });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [cfg, side, parsedAmount, slippageBps]);

  const activeQuote = quoteState.kind === "quote" ? quoteState.quote : null;
  const insufficient = Boolean(user && parsedAmount && parsedAmount > inBalance);
  const canSwap = Boolean(user && activeQuote && !insufficient && !busy);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeQuote || !canSwap || session.kind !== "wallet") return;
    setBusy(true);
    setMsg(null);
    try {
      const outputAtaExists = side === "buy" ? balances.hloAtaExists : balances.usdcAtaExists;
      const sig = await executeSwap({
        config: cfg,
        signer: session.signer,
        quote: activeQuote,
        outputAtaExists,
      });
      setAmount("");
      setMsg({
        kind: "ok",
        text: `Swapped via ${activeQuote.venue === "jupiter" ? "Jupiter" : "Raydium CPMM"}.`,
        sig,
      });
      await loadBalances();
    } catch (err) {
      setMsg({ kind: "err", text: friendlySolanaError(err) });
    } finally {
      setBusy(false);
    }
  }

  const fmtOut = (units: bigint) => (side === "buy" ? fmtHlo(units, 4) : fmtUsdc(units));

  return (
    <div className="swap-panel">
      <form onSubmit={(e) => void onSubmit(e)}>
        <div className="seg">
          <button
            type="button"
            className={side === "buy" ? "on" : ""}
            onClick={() => {
              setSide("buy");
              setAmount("");
              setMsg(null);
            }}
          >
            <HaloLogo size={16} />
            Buy HLO
          </button>
          <button
            type="button"
            className={side === "sell" ? "on" : ""}
            onClick={() => {
              setSide("sell");
              setAmount("");
              setMsg(null);
            }}
          >
            <CoinIcon coin="USDC" size={16} />
            Sell HLO
          </button>
        </div>

        <div className="swap-box">
          <div className="row between">
            <span className="muted small">You pay</span>
            {user && (
              <button
                type="button"
                className="btn small"
                disabled={inBalance <= 0n}
                onClick={() => setAmount(formatUnits(inBalance, inDecimals))}
              >
                Max {side === "buy" ? fmtUsdc(inBalance) : fmtHlo(inBalance, 2)}
              </button>
            )}
          </div>
          <div className="row between">
            <input
              className="swap-amt"
              inputMode="decimal"
              aria-label={`Amount in ${inSymbol}`}
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <TokenLabel symbol={inSymbol} />
          </div>
        </div>

        <div className="swap-box">
          <div className="row between">
            <span className="muted small">Estimated receive</span>
            {activeQuote && (
              <span className="pill pill-plain">
                {activeQuote.venue === "jupiter" ? "Jupiter" : "Raydium CPMM"}
              </span>
            )}
          </div>
          <div className="row between">
            <span className="swap-receive">
              {quoteState.kind === "quoting"
                ? "…"
                : activeQuote
                  ? fmtOut(activeQuote.expectedOut)
                  : "0.00"}
            </span>
            <TokenLabel symbol={outSymbol} />
          </div>
        </div>

        <div className="row between wrap">
          <span className="muted small">Max slippage</span>
          <div className="row">
            {SLIPPAGE_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                className={`btn small ${slip === p ? "on" : ""}`}
                onClick={() => setSlip(p)}
              >
                {p}%
              </button>
            ))}
          </div>
        </div>

        {spotMicro !== null && (
          <div className="stat" style={{ paddingBottom: 0 }}>
            <span className="k">Pool spot rate</span>
            <span className="v">1 HLO ≈ ${(Number(spotMicro) / 1_000_000).toFixed(4)} USDC</span>
          </div>
        )}

        {activeQuote && (
          <div>
            <div className="stat">
              <span className="k">Minimum received (minOut)</span>
              <span className="v">{fmtOut(activeQuote.minOut)} {outSymbol}</span>
            </div>
            {activeQuote.priceImpactPct !== null && (
              <div className="stat">
                <span className="k">Price impact</span>
                <span className={`v ${activeQuote.priceImpactPct > 3 ? "hot" : ""}`}>
                  {activeQuote.priceImpactPct.toFixed(2)}%
                </span>
              </div>
            )}
          </div>
        )}

        {quoteState.kind === "unavailable" && (
          <p className="note" style={{ margin: 0 }}>{quoteState.reason}</p>
        )}

        {!cfg.raydiumPool && quoteState.kind === "idle" && (
          <p className="note" style={{ margin: 0 }}>
            Quotes route through Jupiter when indexed and fall back to the direct Raydium CPMM pool once seeded.
          </p>
        )}

        {insufficient && (
          <p className="warn" style={{ margin: 0 }}>Insufficient {inSymbol} balance in your connected wallet.</p>
        )}

        <button type="submit" className="btn primary wide" disabled={!canSwap}>
          {!user
            ? "Connect Solana wallet to swap"
            : busy
              ? "Swapping…"
              : quoteState.kind === "quoting"
                ? "Getting quote…"
                : activeQuote
                  ? `${side === "buy" ? "Buy" : "Sell"} HLO`
                  : `Enter ${inSymbol} amount`}
        </button>

        {msg && (
          <p className={msg.kind === "ok" ? "success-box" : "error"} style={{ margin: 0 }}>
            {msg.text}{" "}
            {msg.sig && (
              <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">
                View on Solscan
              </a>
            )}
          </p>
        )}
      </form>
    </div>
  );
}
