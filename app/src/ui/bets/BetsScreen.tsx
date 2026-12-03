import { useEffect, useMemo, useState } from "react";
import { betShareUrl, fmtTimeLeft, fmtUsdChip, useBetsFeed, type BetView } from "../../bets/useBets";
import { useConfig } from "../../config/context";
import { useSession } from "../../wallet/session";

export type BetFilter = "open" | "mine" | "price" | "referee" | "finished";

const FILTERS: { id: BetFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "mine", label: "My Calls" },
  { id: "price", label: "Live Prices" },
  { id: "referee", label: "With Friends" },
  { id: "finished", label: "Finished" },
];

export function BetsScreen({
  initialFilter = "open",
  onOpenBet,
  onStartCreate,
  onOpenFaucet,
}: {
  initialFilter?: BetFilter;
  onOpenBet(betId: bigint): void;
  onStartCreate(): void;
  onOpenFaucet(): void;
}) {
  const cfg = useConfig();
  const { session } = useSession();
  const user = session.kind === "wallet" ? session.address : null;
  const { bets, loading, error, reload } = useBetsFeed();

  const [filter, setFilter] = useState<BetFilter>(initialFilter);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 10_000);
    return () => clearInterval(t);
  }, []);

  const filtered = useMemo(() => {
    return bets.filter((b) => {
      const finished = b.status === "settled" || b.status === "refunded";
      if (filter === "open") return !finished;
      if (filter === "finished") return finished;
      if (filter === "price") return b.mode === "price";
      if (filter === "referee") return b.mode === "referee";
      if (filter === "mine") {
        if (!user) return false;
        return (
          b.creator === user ||
          b.duelCounterparty === user ||
          b.referees.includes(user) ||
          b.positions.some((p) => p.user === user)
        );
      }
      return true;
    });
  }, [bets, filter, user]);

  function copyLink(bet: BetView) {
    const url = betShareUrl(cfg.appOrigin, bet.betId);
    void navigator.clipboard?.writeText(url);
    const id = bet.betId.toString();
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  }

  return (
    <div className="bets-home">
      <section className="hero-banner">
        <div className="hero-copy">
          <h1 className="hero-title">Predict anything with friends. Win the pot, or mine HLO.</h1>
          <p className="hero-sub">
            Start a 1-on-1 matchup or group pool in 15 seconds, text the link to a friend, and get paid automatically. If your call misses, you still mine HLO.
          </p>
          <div className="row wrap" style={{ marginTop: 18 }}>
            <button type="button" className="btn primary btn-lg" onClick={onStartCreate}>
              + New Prediction
            </button>
            {cfg.cluster === "devnet" && (
              <button type="button" className="btn btn-lg" onClick={onOpenFaucet}>
                Get Free $1,000 Play Dollars
              </button>
            )}
          </div>
        </div>

        <ol className="how-strip" aria-label="How it works">
          <li>
            <span className="how-num">1</span>
            <div>
              <strong>Create &amp; lock</strong>
              <p className="muted small">Pick a live price or anything with friends.</p>
            </div>
          </li>
          <li>
            <span className="how-num">2</span>
            <div>
              <strong>Send link</strong>
              <p className="muted small">Paste into iMessage, WhatsApp, or X.</p>
            </div>
          </li>
          <li>
            <span className="how-num">3</span>
            <div>
              <strong>Auto-payout</strong>
              <p className="muted small">Winners split 98%. Missed calls mine HLO.</p>
            </div>
          </li>
        </ol>
      </section>

      <section className="feed-section">
        <div className="row between wrap" style={{ marginBottom: 14 }}>
          <div className="filter-pills" role="tablist" aria-label="Filter predictions">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                className={`filter-pill ${filter === f.id ? "on" : ""}`}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <button type="button" className="btn small" onClick={() => void reload()}>
            Refresh
          </button>
        </div>

        {error && <p className="error">{error}</p>}

        {loading && bets.length === 0 ? (
          <div className="card empty-state">
            <p className="muted" style={{ margin: 0 }}>Loading live predictions…</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="card empty-state">
            <h3 style={{ margin: "0 0 6px" }}>
              {filter === "mine"
                ? user
                  ? "You haven't joined any predictions yet"
                  : "Connect your wallet to see your calls"
                : "No predictions in this view yet"}
            </h3>
            <p className="muted" style={{ margin: "0 0 14px" }}>
              Start the first 1-on-1 matchup or group pool in 15 seconds and send the link to a friend.
            </p>
            <button type="button" className="btn primary" onClick={onStartCreate}>
              + New Prediction
            </button>
          </div>
        ) : (
          <div className="bets-grid">
            {filtered.map((bet) => {
              const yesPct = bet.totalPot > 0n ? Number((bet.yesTotal * 100n) / bet.totalPot) : 50;
              const isFinished = bet.status === "settled" || bet.status === "refunded";
              const opp = bet.creatorSide === "yes" ? "NO" : "YES";
              return (
                <article key={bet.betId.toString()} className="card bet-card">
                  <div className="row between wrap" style={{ marginBottom: 8 }}>
                    <div className="row">
                      <span className="pill pill-brand">
                        {bet.format === "duel" ? "1-on-1 Matchup" : "Group Pool"}
                      </span>
                      <span className="pill pill-plain">
                        {bet.mode === "price" ? bet.marketSymbol || "Live Price" : "With Friends"}
                      </span>
                    </div>
                    <span className="muted small">
                      {isFinished
                        ? bet.status === "settled"
                          ? `${bet.winningSide.toUpperCase()} won`
                          : "Refunded"
                        : bet.status === "open" && nowSec < bet.lockTime
                          ? fmtTimeLeft(bet.lockTime, nowSec)
                          : fmtTimeLeft(bet.expiryTime, nowSec)}
                    </span>
                  </div>

                  <h3 className="bet-card-title" onClick={() => onOpenBet(bet.betId)}>
                    {bet.title}
                  </h3>

                  <div className="bet-bar-wrap">
                    <div className="row between small" style={{ marginBottom: 5 }}>
                      <span className="yes-label">YES {fmtUsdChip(bet.yesTotal)}</span>
                      <span className="no-label">NO {fmtUsdChip(bet.noTotal)}</span>
                    </div>
                    <div className="bet-bar">
                      <div className="bet-bar-yes" style={{ width: `${yesPct}%` }} />
                    </div>
                  </div>

                  <div className="row between wrap bet-card-foot">
                    <span className="pot-label">{fmtUsdChip(bet.totalPot)} pot</span>
                    <div className="row">
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => copyLink(bet)}
                      >
                        {copiedId === bet.betId.toString() ? "Copied!" : "Copy Link"}
                      </button>
                      <button
                        type="button"
                        className="btn small primary"
                        onClick={() => onOpenBet(bet.betId)}
                      >
                        {!isFinished && bet.status === "open" && nowSec < bet.lockTime
                          ? bet.format === "duel"
                            ? `Back ${opp} (${fmtUsdChip(bet.duelStake)})`
                            : "Predict & Join"
                          : "View"}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
