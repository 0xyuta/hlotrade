import {
  DEFAULT_P_MIN_MICRO_USDC,
  MAX_EPOCH_EMISSION,
  parseEpochTableCsv,
  parseTableCsv,
  WEIGHT_SCALE,
  type FeeRow,
} from "@hlo/calc";
import { address } from "@solana/kit";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fmtUsdChip, useBetsFeed } from "../../bets/useBets";
import { useConfig } from "../../config/context";
import {
  fetchCheckpointFile,
  fetchLatestFile,
  fetchRecentEpochFiles,
  type CheckpointFile,
  type LatestFile,
} from "../../rewards/files";
import { fetchHloOnChainState, solscanUrl, type HloOnChainState } from "../../solana/hloProgram";
import { computeHloSpotPriceMicroUsdc, readRaydiumPoolReserves } from "../../swap/client";
import { fmtFeeUnits, fmtHlo, shortAddr } from "../format";
import { ProtocolCard } from "../rewards/ProtocolCard";

export interface MinuteSummary {
  minute: number;
  traders: number;
  totalFee: bigint;
  popped: boolean;
  rows: FeeRow[];
}

export function groupMinuteRows(rows: readonly FeeRow[], poppedMinutes: ReadonlySet<number>): MinuteSummary[] {
  const byMinute = new Map<number, FeeRow[]>();
  for (const r of rows) {
    const list = byMinute.get(r.minute);
    if (list) list.push(r);
    else byMinute.set(r.minute, [r]);
  }
  return [...byMinute.entries()]
    .sort(([a], [b]) => b - a)
    .map(([minute, list]) => {
      const sorted = [...list].sort((a, b) => (b.fee > a.fee ? 1 : b.fee < a.fee ? -1 : 0));
      let totalFee = 0n;
      for (const r of sorted) totalFee += r.fee;
      return {
        minute,
        traders: sorted.length,
        totalFee,
        popped: poppedMinutes.has(minute),
        rows: sorted,
      };
    });
}

function fmtRoundClock(launchTime: bigint | null, epochSeconds: bigint, index: number): string {
  if (!launchTime || launchTime <= 0n) return "";
  const ms = Number(launchTime + BigInt(index) * epochSeconds) * 1000;
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function fmtMicroPrice(microUsdc: bigint): string {
  const val = Number(microUsdc) / 1_000_000;
  return `$${val.toFixed(4)}`;
}

export function ExploreScreen({ onOpenBet }: { onOpenBet?: (betId: bigint) => void }) {
  const cfg = useConfig();
  const { bets, reload: reloadBets } = useBetsFeed();
  const [latest, setLatest] = useState<LatestFile | null>(null);
  const [chain, setChain] = useState<HloOnChainState | null>(null);
  const [recentEpochs, setRecentEpochs] = useState<CheckpointFile[]>([]);
  const [viewed, setViewed] = useState<CheckpointFile | null>(null);
  const [launchTime, setLaunchTime] = useState<bigint | null>(null);
  const [epochSeconds, setEpochSeconds] = useState<bigint>(300n);
  const [pMinMicro, setPMinMicro] = useState<bigint>(DEFAULT_P_MIN_MICRO_USDC);
  const [liveSpotMicro, setLiveSpotMicro] = useState<bigint | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lookupInput, setLookupInput] = useState("");
  const [expandedRound, setExpandedRound] = useState<number | null>(null);

  const loadLatest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [file, chain, poolReserves] = await Promise.all([
        fetchLatestFile(cfg.rewardsBase).catch(() => null),
        fetchHloOnChainState({
          rpcUrl: cfg.solanaRpc,
          programId: cfg.programId,
          hloMint: cfg.hloMint,
          usdcMint: cfg.usdcMint,
        }).catch(() => null),
        cfg.raydiumPool
          ? readRaydiumPoolReserves(
              cfg.solanaRpc,
              cfg.raydiumPool,
              address(cfg.usdcMint),
              address(cfg.hloMint),
            ).catch(() => null)
          : Promise.resolve(null),
      ]);

      setLatest(file);
      setChain(chain);
      setViewed(file);
      setLaunchTime(chain?.config?.epochLaunchTime ?? (file?.epochLaunchTime ? BigInt(file.epochLaunchTime) : null));
      setEpochSeconds(chain?.config?.epochSeconds ?? (file?.epochSeconds ? BigInt(file.epochSeconds) : 300n));
      setPMinMicro(chain?.config?.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC);

      if (poolReserves && poolReserves.inputReserve > 0n && poolReserves.outputReserve > 0n) {
        setLiveSpotMicro(computeHloSpotPriceMicroUsdc(poolReserves.inputReserve, poolReserves.outputReserve));
      } else if (file?.spotPriceMicroUsdc) {
        setLiveSpotMicro(BigInt(file.spotPriceMicroUsdc));
      } else {
        setLiveSpotMicro(null);
      }

      if (file) {
        const archived = await fetchRecentEpochFiles(cfg.rewardsBase, file.epoch, 8).catch(() => []);
        setRecentEpochs(archived.length > 0 ? archived : [file]);
      } else {
        setRecentEpochs([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load epoch data.");
    } finally {
      setLoading(false);
    }
  }, [cfg.rewardsBase, cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint, cfg.raydiumPool]);

  useEffect(() => {
    void loadLatest();
  }, [loadLatest]);

  async function onLookup(e: React.FormEvent) {
    e.preventDefault();
    const m = Number(lookupInput.trim());
    if (!Number.isInteger(m) || m < 0) return;
    setLoading(true);
    setError(null);
    try {
      const cp = await fetchCheckpointFile(cfg.rewardsBase, m);
      if (!cp) setError(`No published record found for epoch #${m}.`);
      else setViewed(cp);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Epoch lookup failed.");
    } finally {
      setLoading(false);
    }
  }

  const poppedRounds = useMemo(() => new Set((latest?.pops ?? []).map((p) => p.epoch)), [latest]);

  const settledBets = useMemo(
    () =>
      bets
        .filter((b) => b.status === "settled")
        .sort((a, b) => (b.settledAt || Number(b.betId)) - (a.settledAt || Number(a.betId))),
    [bets],
  );
  const activeBetsCount = useMemo(
    () => bets.filter((b) => b.status !== "settled" && b.status !== "refunded").length,
    [bets],
  );
  const totalSettledVolume = useMemo(
    () => settledBets.reduce((sum, b) => sum + b.totalPot, 0n),
    [settledBets],
  );

  const spotPriceMicro = liveSpotMicro ?? (latest?.spotPriceMicroUsdc ? BigInt(latest.spotPriceMicroUsdc) : pMinMicro);
  const effectivePriceMicro = spotPriceMicro > pMinMicro ? spotPriceMicro : pMinMicro;
  // Volume needed to reach 62.5 HLO cap at 2% fee: 0.50 * (0.02 * V) / P = 62.5 => V = 6,250 * P
  const capVolumeThresholdMicro = 6_250n * effectivePriceMicro;

  const currentEpochVolumeMicro = useMemo(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const launch = Number(launchTime ?? 0n);
    const dur = Math.max(60, Number(epochSeconds));
    let inProgressVol = 0n;
    if (launch > 0 && nowSec >= launch) {
      const curEpochStart = launch + Math.floor((nowSec - launch) / dur) * dur;
      for (const b of settledBets) {
        if (b.settledAt >= curEpochStart) inProgressVol += b.totalPot;
      }
    }
    const latestEpochVol = latest?.epochFeesMicroUsdc ? BigInt(latest.epochFeesMicroUsdc) * 50n : 0n;
    return inProgressVol > 0n ? inProgressVol : latestEpochVol;
  }, [settledBets, launchTime, epochSeconds, latest]);

  const capProgressPct =
    capVolumeThresholdMicro > 0n
      ? Math.min(100, Number((currentEpochVolumeMicro * 100n) / capVolumeThresholdMicro))
      : 0;

  const summaries = useMemo(() => {
    if (!viewed || !viewed.table.trim()) return [];
    try {
      if (viewed.table.startsWith("epoch,user,weight")) {
        const epochRows = parseEpochTableCsv(viewed.table);
        const asFeeRows: FeeRow[] = epochRows.map((r) => ({
          minute: r.epoch,
          user: r.user,
          fee: r.weight / WEIGHT_SCALE,
        }));
        return groupMinuteRows(asFeeRows, poppedRounds);
      }
      return groupMinuteRows(parseTableCsv(viewed.table), poppedRounds);
    } catch {
      return [];
    }
  }, [viewed, poppedRounds]);

  return (
    <>
      {/* Live Protocol Stats Bar */}
      <section className="stats-bar-4" aria-label="Live protocol stats">
        <div className="card stat-tile">
          <span className="muted small">Total Settled Volume</span>
          <strong className="big">{fmtUsdChip(totalSettledVolume)}</strong>
          <span className="muted small">
            {settledBets.length} settled {settledBets.length === 1 ? "prediction" : "predictions"}
          </span>
        </div>

        <div className="card stat-tile">
          <span className="muted small">Active Predictions</span>
          <strong className="big">{activeBetsCount}</strong>
          <span className="muted small">Open or waiting on results</span>
        </div>

        <div className="card stat-tile">
          <span className="muted small">Live HLO Price (P)</span>
          <strong className="big">{fmtMicroPrice(spotPriceMicro)}</strong>
          <span className="muted small">
            Floor {fmtMicroPrice(pMinMicro)} · Raydium CPMM
          </span>
        </div>

        <div className="card stat-tile">
          <div className="row between">
            <span className="muted small">Hourly HLO Pool Progress</span>
            <span className="mono small">{capProgressPct}%</span>
          </div>
          <div className="progress-track" role="progressbar" aria-valuenow={capProgressPct} aria-valuemin={0} aria-valuemax={100}>
            <div className="progress-fill" style={{ width: `${capProgressPct}%` }} />
          </div>
          <span className="muted small">
            {fmtUsdChip(currentEpochVolumeMicro)} / {fmtUsdChip(capVolumeThresholdMicro)} (6,250 × P for {fmtHlo(MAX_EPOCH_EMISSION, 1)} HLO cap)
          </span>
          <span className="faint small">5-min Devnet demo clock · 1-hour production</span>
        </div>
      </section>

      {/* Recent Epochs Table */}
      <section className="card">
        <div className="row between wrap" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="card-h" style={{ margin: 0 }}>Recent Epochs</h2>
            <p className="card-sub" style={{ margin: "4px 0 0" }}>
              Every completed epoch settles its SHA-256 Merkle root on Solana. Quiet epochs emit 0 HLO.
            </p>
          </div>
          <form className="row wrap" onSubmit={(e) => void onLookup(e)}>
            <input
              className="input"
              style={{ width: 124, padding: "7px 10px" }}
              inputMode="numeric"
              placeholder="Epoch #"
              aria-label="Lookup epoch number"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
            />
            <button type="submit" className="btn small">Load</button>
            {viewed !== latest && latest && (
              <button type="button" className="btn small" onClick={() => setViewed(latest)}>
                Latest
              </button>
            )}
            <button
              type="button"
              className="btn small"
              onClick={() => {
                void loadLatest();
                void reloadBets();
              }}
            >
              Refresh
            </button>
          </form>
        </div>

        {error && <p className="error" style={{ marginTop: 10 }}>{error}</p>}

        {loading && recentEpochs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Loading recent epochs…</p>
        ) : recentEpochs.length === 0 ? (
          <p className="note" style={{ margin: 0 }}>
            No epochs published yet. Once the worker publishes its first round, it appears here.
          </p>
        ) : (
          <div className="scroll-x">
            <table className="table cards">
              <thead>
                <tr>
                  <th>Epoch #</th>
                  <th className="num">Settled Fees</th>
                  <th className="num">HLO Price</th>
                  <th className="num">Minted to Losers</th>
                  <th className="num">Added to Vault</th>
                  <th>Vault Popped?</th>
                  <th className="num">Solscan</th>
                </tr>
              </thead>
              <tbody>
                {recentEpochs.map((ep) => {
                  const fees = BigInt(ep.epochFeesMicroUsdc ?? "0");
                  const px = BigInt(ep.effectivePriceMicroUsdc ?? String(pMinMicro));
                  const toLosers = BigInt(ep.toLosers ?? ep.eBound ?? "0");
                  const toVault = BigInt(ep.toVault ?? ep.vaultBound ?? "0");
                  const popped = poppedRounds.has(ep.epoch);
                  const clock = fmtRoundClock(launchTime, epochSeconds, ep.epoch);
                  return (
                    <tr key={ep.epoch}>
                      <td data-label="Epoch #" className="card-title">
                        <button
                          type="button"
                          className="btn small"
                          style={{ padding: "3px 9px" }}
                          onClick={() => setViewed(ep)}
                        >
                          #{ep.epoch}
                        </button>
                        {clock && <span className="muted small minute-clock">{clock}</span>}
                      </td>
                      <td data-label="Settled Fees" className="num">${fmtFeeUnits(fees)}</td>
                      <td data-label="HLO Price" className="num">{fmtMicroPrice(px)}</td>
                      <td data-label="Minted to Losers" className="num up">{fmtHlo(toLosers, 2)} HLO</td>
                      <td data-label="Added to Vault" className="num">{fmtHlo(toVault, 2)} HLO</td>
                      <td data-label="Vault Popped?">
                        {popped ? (
                          <span className="pill pill-good">Yes — popped</span>
                        ) : (
                          <span className="pill pill-plain">No</span>
                        )}
                      </td>
                      <td data-label="Solscan" className="num">
                        <a href={solscanUrl(cfg.cluster, "block", ep.refSlot)} target="_blank" rel="noreferrer">
                          Slot {ep.refSlot}
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Selected Epoch Proof & Loser Breakdown */}
      {viewed && (
        <section className="card">
          <div className="row between wrap" style={{ marginBottom: 8 }}>
            <h3 className="card-h" style={{ margin: 0 }}>Epoch #{viewed.epoch} Merkle Details</h3>
            <span className="mono small muted">Root: {shortAddr(viewed.root)}</span>
          </div>
          {summaries.length === 0 ? (
            <p className="note" style={{ margin: 0 }}>
              No settled missed calls in epoch #{viewed.epoch} (0 HLO emitted — quiet rounds create zero inflation).
            </p>
          ) : (
            <div className="scroll-x">
              <table className="table cards">
                <thead>
                  <tr>
                    <th>Epoch</th>
                    <th className="num">Missed-Call Wallets</th>
                    <th className="num">Fee Weight</th>
                    <th className="num">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {summaries.map((m) => {
                    const isOpen = expandedRound === m.minute;
                    return (
                      <tr key={m.minute}>
                        <td data-label="Epoch" className="card-title">
                          <span className="mono">#{m.minute}</span>
                          {m.popped && <span className="pill pill-good pill-pop">Vault popped</span>}
                        </td>
                        <td data-label="Missed-Call Wallets" className="num">{m.traders}</td>
                        <td data-label="Fee Weight" className="num">${fmtFeeUnits(m.totalFee)}</td>
                        <td data-label="Details" className="num card-actions">
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => setExpandedRound(isOpen ? null : m.minute)}
                          >
                            {isOpen ? "Hide wallets" : `Show ${m.traders}`}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {expandedRound !== null && (() => {
            const chosen = summaries.find((m) => m.minute === expandedRound);
            if (!chosen) return null;
            return (
              <div style={{ marginTop: 14 }}>
                <h4 className="card-h" style={{ fontSize: 14 }}>Missed-call weights in epoch #{chosen.minute}</h4>
                <div className="scroll-x">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Wallet</th>
                        <th className="num">Fee weight</th>
                        <th className="num">Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chosen.rows.map((r) => {
                        const pct = chosen.totalFee > 0n
                          ? (Number((r.fee * 10_000n) / chosen.totalFee) / 100).toFixed(2)
                          : "0.00";
                        return (
                          <tr key={`${chosen.minute}-${r.user}`}>
                            <td className="mono">
                              <a href={solscanUrl(cfg.cluster, "account", r.user)} target="_blank" rel="noreferrer">
                                {shortAddr(r.user)}
                              </a>
                            </td>
                            <td className="num">${fmtFeeUnits(r.fee)}</td>
                            <td className="num">{pct}%</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Protocol & Buybacks (moved from Rewards) */}
      <ProtocolCard chain={chain} />

      {/* Recent Settled Predictions Feed */}
      <section className="card">
        <h3 className="card-h">Recent Settled Predictions</h3>
        <p className="card-sub">
          Click any settled prediction to inspect its on-chain receipt, shareable PNG card, and payout proof.
        </p>
        {settledBets.length === 0 ? (
          <p className="note" style={{ margin: 0 }}>
            No settled predictions yet. Once a prediction finishes on Devnet, it appears here with a direct link to its receipt.
          </p>
        ) : (
          <div className="settled-bets-list">
            {settledBets.slice(0, 10).map((bet) => (
              <a
                key={bet.betId.toString()}
                href={`/predict/${bet.betId.toString()}`}
                className="settled-bet-row"
                onClick={(e) => {
                  if (onOpenBet) {
                    e.preventDefault();
                    onOpenBet(bet.betId);
                  }
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
                    <span className={`pill ${bet.winningSide === "yes" ? "pill-good" : "pill-bad"}`}>
                      {bet.winningSide.toUpperCase()} won
                    </span>
                    <span className="pill pill-plain">
                      {bet.mode === "price" ? `Live Price · ${bet.marketSymbol}` : "With Friends"}
                    </span>
                    <span className="muted small">#{bet.betId.toString()}</span>
                  </div>
                  <strong style={{ color: "var(--text)" }}>{bet.title}</strong>
                </div>
                <div style={{ textAlign: "right", flex: "none" }}>
                  <div className="mono" style={{ fontWeight: 700, color: "var(--text)" }}>
                    {fmtUsdChip(bet.totalPot)} pot
                  </div>
                  <span className="small" style={{ color: "var(--brand)" }}>View receipt →</span>
                </div>
              </a>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
