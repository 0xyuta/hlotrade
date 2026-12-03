import { parseEpochTableCsv, parseTableCsv, WEIGHT_SCALE, type FeeRow } from "@hlo/calc";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfig } from "../../config/context";
import { fetchCheckpointFile, fetchLatestFile, type CheckpointFile, type LatestFile } from "../../rewards/files";
import { fetchHloOnChainState, solscanUrl } from "../../solana/hloProgram";
import { fmtFeeUnits, fmtHlo, shortAddr } from "../format";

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

export function ExploreScreen() {
  const cfg = useConfig();
  const [latest, setLatest] = useState<LatestFile | null>(null);
  const [viewed, setViewed] = useState<CheckpointFile | null>(null);
  const [launchTime, setLaunchTime] = useState<bigint | null>(null);
  const [epochSeconds, setEpochSeconds] = useState<bigint>(300n);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lookupInput, setLookupInput] = useState("");
  const [expandedRound, setExpandedRound] = useState<number | null>(null);

  const loadLatest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [file, chain] = await Promise.all([
        fetchLatestFile(cfg.rewardsBase).catch(() => null),
        fetchHloOnChainState({
          rpcUrl: cfg.solanaRpc,
          programId: cfg.programId,
          hloMint: cfg.hloMint,
          usdcMint: cfg.usdcMint,
        }).catch(() => null),
      ]);
      setLatest(file);
      setViewed(file);
      setLaunchTime(chain?.config?.epochLaunchTime ?? (file?.epochLaunchTime ? BigInt(file.epochLaunchTime) : null));
      setEpochSeconds(chain?.config?.epochSeconds ?? (file?.epochSeconds ? BigInt(file.epochSeconds) : 300n));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load checkpoint data.");
    } finally {
      setLoading(false);
    }
  }, [cfg.rewardsBase, cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint]);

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
      if (!cp) setError(`No published record found for round #${m}.`);
      else setViewed(cp);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Round lookup failed.");
    } finally {
      setLoading(false);
    }
  }

  const poppedRounds = useMemo(() => new Set((latest?.pops ?? []).map((p) => p.epoch)), [latest]);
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
      <section className="card">
        <div className="row between wrap" style={{ marginBottom: 8 }}>
          <div>
            <h2 className="card-h" style={{ margin: 0 }}>Explore on-chain records</h2>
            <p className="card-sub" style={{ margin: "4px 0 0" }}>
              Published Solana reward rounds and verified Merkle roots. Every round matches the SHA-256 root settled on-chain.
            </p>
          </div>
          <form className="row" onSubmit={(e) => void onLookup(e)}>
            <input
              className="input"
              style={{ width: 130, padding: "7px 10px" }}
              inputMode="numeric"
              placeholder="Round #"
              aria-label="Lookup reward round"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
            />
            <button type="submit" className="btn small">Load</button>
            {viewed !== latest && latest && (
              <button type="button" className="btn small" onClick={() => setViewed(latest)}>
                Latest
              </button>
            )}
            <button type="button" className="btn small" onClick={() => void loadLatest()}>
              Refresh
            </button>
          </form>
        </div>

        {error && <p className="error" style={{ marginTop: 10 }}>{error}</p>}

        {loading ? (
          <p className="muted">Loading on-chain round data…</p>
        ) : !viewed ? (
          <p className="note" style={{ margin: "10px 0 0" }}>
            No reward rounds published yet. Once bets settle, each completed round appears here.
          </p>
        ) : (
          <div className="grid2" style={{ marginTop: 10 }}>
            <div>
              <div className="stat">
                <span className="k">Latest round</span>
                <span className="v">#{viewed.epoch}</span>
              </div>
              <div className="stat">
                <span className="k">Reference slot</span>
                <span className="v">
                  <a href={solscanUrl(cfg.cluster, "block", viewed.refSlot)} target="_blank" rel="noreferrer">
                    {viewed.refSlot}
                  </a>
                </span>
              </div>
            </div>
            <div>
              <div className="stat">
                <span className="k">Total HLO entitled</span>
                <span className="v">{fmtHlo(BigInt(viewed.totalEntitled), 4)} HLO</span>
              </div>
              <div className="stat">
                <span className="k">Merkle root</span>
                <span className="v mono">{shortAddr(viewed.root)}</span>
              </div>
            </div>
          </div>
        )}
      </section>

      {viewed && (
        <section className="card">
          <h3 className="card-h">Activity in round #{viewed.epoch}</h3>
          {summaries.length === 0 ? (
            <p className="note" style={{ margin: 0 }}>No settled bet losses in this round (0 HLO emitted).</p>
          ) : (
            <div className="scroll-x">
              <table className="table cards">
                <thead>
                  <tr>
                    <th>Round</th>
                    <th className="num">Wallets</th>
                    <th className="num">Fee weight</th>
                    <th className="num">Emission</th>
                    <th className="num">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {summaries.map((m) => {
                    const isOpen = expandedRound === m.minute;
                    const clock = fmtRoundClock(launchTime, epochSeconds, m.minute);
                    const emittedLabel =
                      viewed.eBound !== undefined
                        ? `${fmtHlo(BigInt(viewed.eBound), 2)} HLO (+${fmtHlo(BigInt(viewed.vaultBound ?? "0"), 2)} vault)`
                        : "Model A Smooth";
                    return (
                      <tr key={m.minute}>
                        <td data-label="Round" className="card-title">
                          <span className="mono">#{m.minute}</span>
                          {m.popped && <span className="pill pill-good pill-pop">Vault popped</span>}
                          {clock && <span className="muted small minute-clock">{clock}</span>}
                        </td>
                        <td data-label="Wallets" className="num">{m.traders}</td>
                        <td data-label="Fee weight" className="num">${fmtFeeUnits(m.totalFee)}</td>
                        <td data-label="Emission" className="num">{emittedLabel}</td>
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
                <h4 className="card-h" style={{ fontSize: 14 }}>Loser weights in round #{chosen.minute}</h4>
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
    </>
  );
}
