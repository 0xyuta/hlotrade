import { useEffect, useRef, useState } from "react";
import { useConfig } from "../../config/context";
import { useAccount } from "../../phoenix/AccountProvider";
import {
  DEFAULT_SLIPPAGE_PCT,
  estimateLiq,
  limitFromPct,
  sizeFromMargin,
} from "../../phoenix/categories";
import { placeDevnetFillOrder } from "../../phoenix/devnetTrade";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { placeFlightLimitOrder, placeFlightMarketOrder } from "../../phoenix/trade";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { fmtPx, fmtUsd } from "../format";
import { EnableGate } from "./EnableGate";

const LIMIT_PRESETS = [-10, -5, -1, 0, 1, 5, 10];

function limitDistance(px: number, ref: number): string | null {
  if (!(px > 0) || !(ref > 0)) return null;
  const d = ((px - ref) / ref) * 100;
  if (Math.abs(d) < 0.005) return "at the current price";
  return `${Math.abs(d).toFixed(2)}% ${d > 0 ? "above" : "below"} the current price`;
}

export interface OrderResult {
  coin: string;
  ok: boolean;
  text: string;
}

/**
 * Clean perps order form (NO pre-order fee % banner, NO Post-Only toggle in v1 so every
 * market/limit order routes cleanly through Flight with direct Wallet Standard signing).
 */
export function OrderForm({ coin, onResult }: { coin: string; onResult?: (r: OrderResult) => void }) {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const { client, market, price } = usePhoenix();
  const account = useAccount();
  const m = market(coin);
  const ref = price(coin) ?? m?.markPx ?? 0;

  const [kind, setKind] = useState<"market" | "limit">("market");
  const [isLong, setIsLong] = useState(true);
  const [margin, setMargin] = useState("");
  const [leverage, setLeverage] = useState(5);
  const [limitPx, setLimitPx] = useState("");
  const [slippagePct, setSlippagePct] = useState(String(DEFAULT_SLIPPAGE_PCT));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (!m) return <section className="card"><p className="muted">Loading market…</p></section>;

  const maxLev = Math.max(1, m.maxLeverage);
  const lev = Math.min(leverage, maxLev);
  const parsedLimit = Number(limitPx);
  const entry = kind === "limit" ? (Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 0) : ref;
  const marginN = Number(margin);
  const baseUnits =
    entry > 0 && Number.isFinite(marginN) && marginN > 0
      ? sizeFromMargin(marginN, lev, entry, m.baseLotsDecimals)
      : "0";
  const sizeN = Number(baseUnits);
  const notional = sizeN * entry;
  const liq = sizeN > 0 ? estimateLiq(entry, isLong, lev, maxLev) : null;
  const ready = session.kind === "wallet" && account.status === "ready";
  const canSubmit = ready && !busy && sizeN > 0 && entry > 0 && (kind === "market" || parsedLimit > 0);

  const submit = async () => {
    if (!canSubmit || session.kind !== "wallet") return;
    setBusy(true);
    setMsg(null);
    const show = (r: { ok: boolean; text: string; sig?: string }) =>
      alive.current ? setMsg(r) : onResult?.({ coin: m.symbol, ok: r.ok, text: r.text });

    try {
      let sig: string;
      if (cfg.cluster === "mainnet-beta") {
        sig =
          kind === "market"
            ? await placeFlightMarketOrder({
                client,
                sendIxs,
                authority: session.address,
                symbol: m.symbol,
                isLong,
                baseUnits,
                slippagePct: Number(slippagePct) || DEFAULT_SLIPPAGE_PCT,
                refPrice: ref,
              })
            : await placeFlightLimitOrder({
                client,
                sendIxs,
                authority: session.address,
                symbol: m.symbol,
                isLong,
                priceUsd: limitPx.trim(),
                baseUnits,
              });
      } else {
        const res = await placeDevnetFillOrder({
          sendIxs,
          authority: session.address,
          builder: cfg.builder,
          usdcMint: cfg.usdcMint,
          builderFeeBps: cfg.builderFeeBps,
          symbol: m.symbol,
          orderKind: kind,
          isLong,
          priceUsd: entry,
          baseUnits,
          notionalUsd: notional,
        });
        sig = res.signature;
        account.recordDevnetFill({
          symbol: m.symbol,
          isLong,
          size: sizeN,
          price: entry,
          feeUsd: Number(res.feeMicroUsdc) / 1e6,
          marginUsd: marginN,
          signature: sig,
        });
      }

      show({
        ok: true,
        text: `${isLong ? "Long" : "Short"} ${baseUnits} ${m.symbol} confirmed.`,
        sig,
      });
      setMargin("");
    } catch (e) {
      show({ ok: false, text: friendlySolanaError(e) });
    } finally {
      if (alive.current) setBusy(false);
      account.refresh();
    }
  };

  return (
    <section className="card order-form">
      <div className="seg">
        <button className={kind === "market" ? "on" : ""} onClick={() => setKind("market")}>Market</button>
        <button
          className={kind === "limit" ? "on" : ""}
          onClick={() => {
            setKind("limit");
            if (limitPx === "" && ref > 0) setLimitPx(limitFromPct(ref, 0));
          }}
        >
          Limit
        </button>
      </div>
      <div className="seg side">
        <button className={isLong ? "on long" : ""} onClick={() => setIsLong(true)}>Long</button>
        <button className={!isLong ? "on short" : ""} onClick={() => setIsLong(false)}>Short</button>
      </div>

      <div className="row between small">
        <span className="muted">Available</span>
        <span className="num">{session.kind === "wallet" ? `$${fmtUsd(account.phoenixUsdc)}` : "—"}</span>
      </div>

      {kind === "limit" && (
        <div className="field">
          <label htmlFor="lpx">Limit price</label>
          <input id="lpx" className="input" inputMode="decimal" placeholder={fmtPx(ref)} value={limitPx} onChange={(e) => setLimitPx(e.target.value)} />
          <div className="row limit-presets">
            {LIMIT_PRESETS.map((p) => (
              <button key={p} type="button" className="btn small" disabled={!(ref > 0)} onClick={() => setLimitPx(limitFromPct(ref, p))}>
                {p === 0 ? "Price" : `${p > 0 ? "+" : "−"}${Math.abs(p)}%`}
              </button>
            ))}
          </div>
          {limitDistance(parsedLimit, ref) && <span className="muted small">{limitDistance(parsedLimit, ref)}</span>}
        </div>
      )}

      <div className="field">
        <label htmlFor="margin">Margin (USDC)</label>
        <input id="margin" className="input" inputMode="decimal" placeholder="0.00" value={margin} onChange={(e) => setMargin(e.target.value)} />
      </div>

      <div className="field">
        <label htmlFor="lev">Leverage: <span className="num">{lev}×</span> · cross</label>
        <input id="lev" type="range" min={1} max={maxLev} step={1} value={lev} onChange={(e) => setLeverage(Number(e.target.value))} />
      </div>

      {kind === "market" && (
        <div className="field">
          <label htmlFor="slip">Max slippage (%)</label>
          <input id="slip" className="input" inputMode="decimal" value={slippagePct} onChange={(e) => setSlippagePct(e.target.value)} />
        </div>
      )}

      <div className="stat"><span className="k">Size</span><span className="v">{sizeN > 0 ? `${baseUnits} ${m.symbol}` : "—"}</span></div>
      <div className="stat"><span className="k">Order value</span><span className="v">${fmtUsd(notional)}</span></div>
      <div className="stat"><span className="k">Est. liquidation</span><span className="v">{liq ? fmtPx(liq) : "—"}</span></div>

      {!ready ? (
        <EnableGate />
      ) : (
        <button className={`btn wide ${isLong ? "long" : "short"}`} disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? "Confirm in wallet…" : `${isLong ? "Long" : "Short"} ${m.symbol}`}
        </button>
      )}

      {sizeN === 0 && marginN > 0 && entry > 0 && <p className="muted small">Margin is too small for one lot of {m.symbol}.</p>}
      {ready && marginN > account.phoenixUsdc && <p className="muted small">Exceeds available collateral (${fmtUsd(account.phoenixUsdc)}).</p>}
      {msg && (
        <p className={msg.ok ? "note small" : "error small"}>
          {msg.text}{" "}
          {msg.sig && (
            <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">Solscan ↗</a>
          )}
        </p>
      )}
    </section>
  );
}
