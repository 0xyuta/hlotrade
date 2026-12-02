import { useState } from "react";
import { useConfig } from "../../config/context";
import { useAccount } from "../../phoenix/AccountProvider";
import { DEFAULT_SLIPPAGE_PCT } from "../../phoenix/categories";
import { placeDevnetFillOrder } from "../../phoenix/devnetTrade";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import { cancelPhoenixOrder, placeFlightMarketOrder } from "../../phoenix/trade";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { fmtPx, fmtUsd, signedUsd } from "../format";

type TabId = "positions" | "orders" | "history";

export function AccountTabs() {
  const cfg = useConfig();
  const { session, sendIxs } = useSession();
  const { client, price } = usePhoenix();
  const account = useAccount();
  const [tab, setTab] = useState<TabId>("positions");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  const canAct = session.kind === "wallet" && account.status === "ready" && busy === null;

  const closePosition = async (symbol: string, size: number) => {
    if (session.kind !== "wallet") return;
    setBusy(`close:${symbol}`);
    setMsg(null);
    try {
      const ref = price(symbol) ?? 0;
      const absSize = Math.abs(size);
      const isLong = size < 0;
      let sig: string;
      if (cfg.cluster === "mainnet-beta") {
        sig = await placeFlightMarketOrder({
          client,
          sendIxs,
          authority: session.address,
          symbol,
          isLong,
          baseUnits: String(absSize),
          slippagePct: DEFAULT_SLIPPAGE_PCT,
          refPrice: ref,
        });
      } else {
        const res = await placeDevnetFillOrder({
          sendIxs,
          authority: session.address,
          builder: cfg.builder,
          usdcMint: cfg.usdcMint,
          builderFeeBps: cfg.builderFeeBps,
          symbol,
          orderKind: "market",
          isLong,
          priceUsd: ref,
          baseUnits: String(absSize),
          notionalUsd: absSize * ref,
        });
        sig = res.signature;
        account.recordDevnetFill({
          symbol,
          isLong,
          size: absSize,
          price: ref,
          feeUsd: Number(res.feeMicroUsdc) / 1e6,
          marginUsd: 0,
          signature: sig,
        });
      }
      setMsg({ ok: true, text: `Closed ${symbol} position.`, sig });
    } catch (e) {
      setMsg({ ok: false, text: friendlySolanaError(e) });
    } finally {
      setBusy(null);
      account.refresh();
    }
  };

  const cancelOrder = async (symbol: string, priceTicks: bigint, orderSequenceNumber: string) => {
    if (session.kind !== "wallet") return;
    setBusy(`cancel:${orderSequenceNumber}`);
    setMsg(null);
    try {
      const sig = await cancelPhoenixOrder({
        client,
        sendIxs,
        authority: session.address,
        symbol,
        priceTicks,
        orderSequenceNumber,
      });
      setMsg({ ok: true, text: `Cancelled ${symbol} order.`, sig });
    } catch (e) {
      setMsg({ ok: false, text: friendlySolanaError(e) });
    } finally {
      setBusy(null);
      account.refresh();
    }
  };

  return (
    <section className="card account-tabs">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "positions"} className={`tab ${tab === "positions" ? "on" : ""}`} onClick={() => setTab("positions")}>
          Positions ({account.positions.length})
        </button>
        <button role="tab" aria-selected={tab === "orders"} className={`tab ${tab === "orders" ? "on" : ""}`} onClick={() => setTab("orders")}>
          Open orders ({account.openOrders.length})
        </button>
        <button role="tab" aria-selected={tab === "history"} className={`tab ${tab === "history" ? "on" : ""}`} onClick={() => setTab("history")}>
          Trade history
        </button>
      </div>

      {account.error && <p className="error small">{account.error}</p>}
      {msg && (
        <p className={msg.ok ? "note small" : "error small"}>
          {msg.text}{" "}
          {msg.sig && <a href={solscanUrl(cfg.cluster, "tx", msg.sig)} target="_blank" rel="noreferrer">Solscan ↗</a>}
        </p>
      )}

      {tab === "positions" && (
        <div className="scroll-x">
          {account.positions.length === 0 ? (
            <p className="muted small">No open positions.</p>
          ) : (
            <table className="table cards">
              <thead>
                <tr>
                  <th>Market</th>
                  <th className="num">Size</th>
                  <th className="num">Entry</th>
                  <th className="num">Mark</th>
                  <th className="num">PnL</th>
                  <th className="num">Liq.</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.positions.map((p) => {
                  const live = price(p.symbol) ?? p.markPx;
                  const pnl = live > 0 && p.entryPx > 0 ? (live - p.entryPx) * p.size : p.unrealizedPnl;
                  return (
                    <tr key={p.symbol}>
                      <td className="card-title">
                        <span className={p.size > 0 ? "up" : "down"}>
                          {p.symbol} {p.size > 0 ? "long" : "short"}
                        </span>
                      </td>
                      <td className="num" data-label="Size">{Math.abs(p.size)}</td>
                      <td className="num" data-label="Entry">{fmtPx(p.entryPx)}</td>
                      <td className="num" data-label="Mark">{fmtPx(live)}</td>
                      <td className={`num ${pnl >= 0 ? "up" : "down"}`} data-label="PnL">{signedUsd(pnl)}</td>
                      <td className="num" data-label="Liq.">{p.liquidationPx ? fmtPx(p.liquidationPx) : "—"}</td>
                      <td className="card-actions">
                        <button className="btn small" disabled={!canAct} onClick={() => void closePosition(p.symbol, p.size)}>
                          {busy === `close:${p.symbol}` ? "Closing…" : "Close"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "orders" && (
        <div className="scroll-x">
          {account.openOrders.length === 0 ? (
            <p className="muted small">No open orders.</p>
          ) : (
            <table className="table cards">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Side</th>
                  <th className="num">Price</th>
                  <th className="num">Size</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.openOrders.map((o) => (
                  <tr key={`${o.symbol}-${o.orderSequenceNumber}`}>
                    <td className="card-title">{o.symbol}</td>
                    <td className={o.side === "bid" ? "up" : "down"} data-label="Side">{o.side === "bid" ? "Buy" : "Sell"}</td>
                    <td className="num" data-label="Price">{fmtPx(o.priceUsd)}</td>
                    <td className="num" data-label="Size">{o.size}</td>
                    <td className="card-actions">
                      <button className="btn small" disabled={!canAct} onClick={() => void cancelOrder(o.symbol, o.priceTicks, o.orderSequenceNumber)}>
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "history" && (
        <div className="scroll-x">
          {account.fills.length === 0 ? (
            <p className="muted small">No trades yet.</p>
          ) : (
            <table className="table cards">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Market</th>
                  <th>Side</th>
                  <th className="num">Price</th>
                  <th className="num">Size</th>
                  <th className="num">PnL</th>
                  <th>Tx</th>
                </tr>
              </thead>
              <tbody>
                {account.fills.slice(0, 50).map((f) => (
                  <tr key={f.id}>
                    <td className="small" data-label="Time">{new Date(f.time).toLocaleString()}</td>
                    <td className="card-title">{f.symbol}</td>
                    <td className={f.side === "buy" ? "up" : "down"} data-label="Side">{f.side === "buy" ? "Buy" : "Sell"}</td>
                    <td className="num" data-label="Price">{fmtPx(f.price)}</td>
                    <td className="num" data-label="Size">{f.size}</td>
                    <td className={`num ${f.realizedPnl >= 0 ? "up" : "down"}`} data-label="PnL">{f.realizedPnl ? signedUsd(f.realizedPnl) : "—"}</td>
                    <td className="small" data-label="Tx">
                      {f.signature ? (
                        <a href={solscanUrl(cfg.cluster, "tx", f.signature)} target="_blank" rel="noreferrer">Solscan ↗</a>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
