import { useMemo, useState } from "react";
import { address, type Address } from "@solana/kit";
import {
  computeLockAndExpiry,
  defaultCustomDatetimeLocal,
  formatLocalSettlementPreview,
  MAX_CUSTOM_LEAD_SECS,
  parseDatetimeLocalToUnixSec,
  toDatetimeLocalValue,
  validateCustomExpiry,
} from "../../bets/timePicker";
import { betShareUrl, fmtUsdChip, usePlayDollars, type BetView } from "../../bets/useBets";
import { useConfig } from "../../config/context";
import type { MarketCategory } from "../../phoenix/categories";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import {
  BET_ACTION_CU,
  buildCreateBetIx,
  COMP_GTE,
  COMP_LT,
  fetchBetsConfig,
  FORMAT_DUEL_1V1,
  FORMAT_GROUP_POT,
  MODE_CUSTOM_REFEREE,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
} from "../../solana/betsProgram";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { CoinIcon } from "../CoinIcon";
import { fmtPx, fmtUsdc } from "../format";
import { Modal } from "../Modal";
import { ShareCardPanel } from "./ShareCardPanel";

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const POPULAR_MARKETS = [
  "SOL",
  "BTC",
  "ETH",
  "NVDA",
  "TSLA",
  "GOLD",
  "AAPL",
  "OIL",
  "AMZN",
  "META",
  "MSFT",
  "SPCX",
] as const;
const POPULAR_RANK = new Map<string, number>(POPULAR_MARKETS.map((s, i) => [s, i]));

const FRIEND_IDEAS = [
  "Lakers win tonight",
  "Alex runs 5km this week",
  "It rains here this weekend",
  "Our team finishes on time",
] as const;

const DURATION_PRESETS = [
  { label: "2m (demo)", secs: 120 },
  { label: "5m (demo)", secs: 300 },
  { label: "1h", secs: 3600 },
  { label: "24h", secs: 86_400 },
  { label: "1 week", secs: 7 * 86_400 },
] as const;

const FORFEIT_PRESETS = [
  { label: "60s (demo)", secs: 60 },
  { label: "12 hours", secs: 12 * 3600 },
  { label: "24 hours", secs: 24 * 3600 },
] as const;

const STAKE_CHIPS = [5, 10, 25, 50] as const;

const MARKET_CATS: { id: "all" | MarketCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "crypto", label: "Crypto" },
  { id: "equities", label: "US Stocks" },
  { id: "commodities", label: "Gold & Oil" },
  { id: "fx", label: "Currencies" },
  { id: "pre-ipo", label: "Pre-IPO" },
];

function formatTargetDefault(px: number): string {
  if (!Number.isFinite(px) || px <= 0) return "";
  if (px >= 1000) return String(Math.round(px * 1.02));
  if (px >= 10) return (px * 1.02).toFixed(2);
  return (px * 1.02).toFixed(4);
}

export function CreateBetModal({
  onClose,
  onCreated,
}: {
  onClose(): void;
  onCreated(betId: bigint): void;
}) {
  const cfg = useConfig();
  const { session, wallets, connect, connecting, sendIxs } = useSession();
  const { markets, price } = usePhoenix();
  const user = session.kind === "wallet" ? session.address : null;
  const { balance, faucetBusy, faucetMsg, claimFreeDollars, reload: reloadBalance } = usePlayDollars(user);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [mode, setMode] = useState<"price" | "referee">("price");

  // Step 1 — Live Price state
  const [cat, setCat] = useState<"all" | MarketCategory>("all");
  const [marketSearch, setMarketSearch] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState("SOL");
  const [comparator, setComparator] = useState<"gte" | "lt">("gte");
  const [targetPriceText, setTargetPriceText] = useState("");

  // Shared timing state (preset chips OR custom local date & time)
  const [timingMode, setTimingMode] = useState<"preset" | "custom">("preset");
  const [durationSecs, setDurationSecs] = useState<number>(300);
  const [customExpiryValue, setCustomExpiryValue] = useState<string>(() => defaultCustomDatetimeLocal());
  const [customCutoffValue, setCustomCutoffValue] = useState<string>("");

  // Step 1 — With Friends state
  const [customTitle, setCustomTitle] = useState("");
  const [refCount, setRefCount] = useState<1 | 3>(1);
  const [refInputs, setRefInputs] = useState<[string, string, string]>(["", "", ""]);
  const [forfeitSecs, setForfeitSecs] = useState<number>(60);

  // Step 2 — Format & Amount
  const [format, setFormat] = useState<"duel" | "group">("duel");
  const [creatorSide, setCreatorSide] = useState<"yes" | "no">("yes");
  const [stakeText, setStakeText] = useState("10");

  // Submit & Celebration state
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [created, setCreated] = useState<{ betId: bigint; sig: string; title: string; expiryTime: number; lockTime: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const selectedMarket = useMemo(
    () => markets.find((m) => m.symbol === selectedSymbol) ?? markets[0] ?? null,
    [markets, selectedSymbol],
  );
  const livePx = selectedMarket ? (price(selectedMarket.symbol) ?? selectedMarket.markPx) : 0;

  const filteredMarkets = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    const list = markets
      .filter((m) => cat === "all" || m.category === cat)
      .filter((m) => !q || m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));

    const sorted = [...list].sort((a, b) => {
      if (cat === "all" && !q) {
        const ra = POPULAR_RANK.get(a.symbol) ?? 999;
        const rb = POPULAR_RANK.get(b.symbol) ?? 999;
        if (ra !== rb) return ra - rb;
      }
      return a.symbol.localeCompare(b.symbol);
    });
    return sorted.slice(0, 24);
  }, [markets, cat, marketSearch]);

  const effectiveTargetStr = targetPriceText.trim() || formatTargetDefault(livePx);
  const targetNum = Number(effectiveTargetStr);
  const targetPrice1e6 = Number.isFinite(targetNum) && targetNum > 0 ? BigInt(Math.round(targetNum * 1_000_000)) : 0n;

  const computedTitle =
    mode === "price"
      ? `${selectedSymbol} ${comparator === "gte" ? "above" : "below"} $${effectiveTargetStr || "—"}`
      : customTitle.trim();

  const stakeNum = Number(stakeText.trim());
  const stakeMicro =
    Number.isFinite(stakeNum) && stakeNum >= 1 ? BigInt(Math.round(stakeNum * 1_000_000)) : 0n;

  const activeRefs = refInputs.slice(0, refCount).map((s) => s.trim());

  const nowSecForBounds = Math.floor(Date.now() / 1000);
  const minDatetimeLocal = toDatetimeLocalValue(nowSecForBounds + 120);
  const maxDatetimeLocal = toDatetimeLocalValue(nowSecForBounds + MAX_CUSTOM_LEAD_SECS);
  const parsedCustomExpiry = parseDatetimeLocalToUnixSec(customExpiryValue);
  const customPreviewText = parsedCustomExpiry ? formatLocalSettlementPreview(parsedCustomExpiry) : null;

  function validateStep1(): string | null {
    if (mode === "price") {
      if (!selectedSymbol) return "Pick a market first.";
      if (targetPrice1e6 <= 0n) return "Enter a target price above $0.";
    } else {
      if (!customTitle.trim()) return "Write a short question for your prediction.";
      if (customTitle.trim().length > 96) return "Keep the question under 96 characters.";
      const seen = new Set<string>();
      for (let i = 0; i < refCount; i++) {
        const r = activeRefs[i];
        if (!BASE58_RE.test(r)) return `Enter a valid Solana wallet address for Referee #${i + 1}.`;
        if (user && r === user) return "You cannot be the referee for your own prediction.";
        if (seen.has(r)) return "Each referee wallet must be unique.";
        seen.add(r);
      }
    }

    if (timingMode === "custom") {
      const nowSec = Math.floor(Date.now() / 1000);
      const timing = computeLockAndExpiry({
        timingMode: "custom",
        durationSecs,
        customExpiryValue,
        customCutoffValue: mode === "referee" ? customCutoffValue : "",
        format,
        nowSec,
      });
      if (!timing.ok) return timing.error;
    }

    return null;
  }

  function validateStep2(): string | null {
    if (stakeMicro < 1_000_000n) return "Minimum stake is $1.";
    return null;
  }

  function goNext() {
    setErr(null);
    if (step === 1) {
      const problem = validateStep1();
      if (problem) return setErr(problem);
      setStep(2);
      return;
    }
    if (step === 2) {
      const problem = validateStep2();
      if (problem) return setErr(problem);
      setStep(3);
    }
  }

  async function submitBet() {
    setErr(null);
    if (!user) {
      setErr("Connect your wallet to create this prediction.");
      return;
    }
    const p1 = validateStep1();
    if (p1) return setErr(p1);
    const p2 = validateStep2();
    if (p2) return setErr(p2);
    if (stakeMicro > balance) {
      setErr("Not enough play dollars in your wallet. Grab $1,000 free below!");
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const timing = computeLockAndExpiry({
      timingMode,
      durationSecs,
      customExpiryValue,
      customCutoffValue: mode === "referee" ? customCutoffValue : "",
      format,
      nowSec,
    });
    if (!timing.ok) {
      setErr(timing.error);
      return;
    }

    setSubmitting(true);
    try {
      const betsCfg = await fetchBetsConfig(cfg.solanaRpc, cfg.betsProgramId);
      if (!betsCfg) throw new Error("Prediction program is not initialized on this network.");
      const nextBetId = betsCfg.nextBetId;

      const ix = await buildCreateBetIx({
        creator: address(user),
        usdcMint: address(cfg.usdcMint),
        programId: address(cfg.betsProgramId),
        nextBetId,
        format: format === "duel" ? FORMAT_DUEL_1V1 : FORMAT_GROUP_POT,
        mode: mode === "price" ? MODE_PHOENIX_PRICE : MODE_CUSTOM_REFEREE,
        creatorSide: creatorSide === "yes" ? SIDE_YES : SIDE_NO,
        stake: stakeMicro,
        title: computedTitle.slice(0, 96),
        marketSymbol: mode === "price" ? selectedSymbol : "",
        targetPrice1e6: mode === "price" ? targetPrice1e6 : 0n,
        comparator: comparator === "gte" ? COMP_GTE : COMP_LT,
        lockTime: timing.lockTime,
        expiryTime: timing.expiryTime,
        forfeitWindowSecs: mode === "referee" ? BigInt(forfeitSecs) : 0n,
        refereeTimeoutSecs: mode === "referee" ? BigInt(Math.max(forfeitSecs * 2, 3600)) : 0n,
        referees: mode === "referee" ? (activeRefs.map((r) => address(r)) as Address[]) : [],
      });

      const sig = await sendIxs([ix], { computeUnits: BET_ACTION_CU });
      await reloadBalance();
      setCreated({
        betId: nextBetId,
        sig,
        title: computedTitle.slice(0, 96),
        lockTime: Number(timing.lockTime),
        expiryTime: Number(timing.expiryTime),
      });
    } catch (e) {
      setErr(friendlySolanaError(e));
    } finally {
      setSubmitting(false);
    }
  }

  function renderTimingSection(label: string, allowCustomCutoff: boolean) {
    const customCheck = timingMode === "custom" ? validateCustomExpiry(customExpiryValue, nowSecForBounds) : null;
    return (
      <div className="field" style={{ marginTop: 4 }}>
        <label>{label}</label>
        <div className="row wrap">
          {DURATION_PRESETS.map((d) => (
            <button
              key={d.secs}
              type="button"
              className={`chip-btn ${timingMode === "preset" && durationSecs === d.secs ? "on" : ""}`}
              onClick={() => {
                setTimingMode("preset");
                setDurationSecs(d.secs);
                setErr(null);
              }}
            >
              {d.label}
            </button>
          ))}
          <button
            type="button"
            className={`chip-btn ${timingMode === "custom" ? "on" : ""}`}
            onClick={() => {
              setTimingMode("custom");
              if (!customExpiryValue) setCustomExpiryValue(defaultCustomDatetimeLocal());
              setErr(null);
            }}
          >
            Custom date &amp; time
          </button>
        </div>

        {timingMode === "custom" && (
          <div className="custom-time-box">
            <label htmlFor="custom-expiry-input" className="small" style={{ fontWeight: 600 }}>
              End date &amp; time (your local time)
            </label>
            <input
              id="custom-expiry-input"
              type="datetime-local"
              className="input"
              min={minDatetimeLocal}
              max={maxDatetimeLocal}
              value={customExpiryValue}
              onChange={(e) => {
                setCustomExpiryValue(e.target.value);
                setErr(null);
              }}
            />
            {customCheck && !customCheck.ok ? (
              <p className="small down" style={{ margin: "2px 0 0", fontWeight: 600 }}>
                {customCheck.error}
              </p>
            ) : customPreviewText ? (
              <p className="custom-time-preview">{customPreviewText}</p>
            ) : null}

            {allowCustomCutoff && (
              <details className="cutoff-details">
                <summary>Optional: custom entry cutoff</summary>
                <input
                  id="custom-cutoff-input"
                  type="datetime-local"
                  aria-label="Optional custom entry cutoff"
                  className="input"
                  min={minDatetimeLocal}
                  max={customExpiryValue || maxDatetimeLocal}
                  value={customCutoffValue}
                  onChange={(e) => {
                    setCustomCutoffValue(e.target.value);
                    setErr(null);
                  }}
                />
                <span className="muted small">
                  Leave blank to close entries automatically before settlement.
                </span>
              </details>
            )}
          </div>
        )}
      </div>
    );
  }

  // Celebration screen right after creation!
  if (created) {
    const link = betShareUrl(cfg.appOrigin, created.betId);
    const opp = creatorSide === "yes" ? "NO" : "YES";
    const previewBet: BetView = {
      betId: created.betId,
      pubkey: "",
      escrowVault: "",
      creator: user ?? "",
      format,
      mode,
      status: "open",
      statusCode: 0,
      title: created.title,
      marketSymbol: mode === "price" ? selectedSymbol : "",
      targetPrice1e6: mode === "price" ? targetPrice1e6 : 0n,
      comparator,
      settledPrice1e6: 0n,
      settledPriceTs: 0,
      duelStake: stakeMicro,
      lockTime: created.lockTime,
      expiryTime: created.expiryTime,
      forfeitWindowSecs: mode === "referee" ? forfeitSecs : 0,
      refereeTimeoutSecs: mode === "referee" ? Math.max(forfeitSecs * 2, 3600) : 0,
      referees: mode === "referee" ? activeRefs : [],
      refereeVotes: mode === "referee" ? activeRefs.map(() => "none") : [],
      yesTotal: creatorSide === "yes" ? stakeMicro : 0n,
      noTotal: creatorSide === "no" ? stakeMicro : 0n,
      totalPot: stakeMicro,
      yesCount: creatorSide === "yes" ? 1 : 0,
      noCount: creatorSide === "no" ? 1 : 0,
      duelCounterparty: null,
      creatorSide,
      proposedOutcome: "none",
      proposer: null,
      proposerSide: "none",
      proposedAt: 0,
      disputedAt: 0,
      proofUrl: "",
      winningSide: "none",
      settledAt: 0,
      feeCollected: 0n,
      payoutPool: 0n,
      totalPaidOut: 0n,
      losersEarnHlo: false,
      positions: user ? [{ user, side: creatorSide, amount: stakeMicro, claimed: false }] : [],
    };

    return (
      <Modal
        title="Prediction Ready! Send This Link to Your Friend"
        onClose={() => onCreated(created.betId)}
        className="modal-wide"
        footer={
          <div className="modal-foot-actions">
            <a
              className="btn"
              href={solscanUrl(cfg.cluster, "tx", created.sig)}
              target="_blank"
              rel="noreferrer"
            >
              View Receipt
            </a>
            <button
              type="button"
              className="btn primary"
              onClick={() => onCreated(created.betId)}
            >
              Open Prediction Page
            </button>
          </div>
        }
      >
        <div className="celebrate-card">
          <div className="celebrate-badge">Locked in on Solana</div>
          <h3 style={{ margin: "6px 0 4px", fontSize: 19 }}>{created.title}</h3>
          <p className="muted" style={{ margin: "0 0 14px" }}>
            You backed <strong>{creatorSide.toUpperCase()}</strong> with <strong>{fmtUsdChip(stakeMicro)}</strong>. Share this link or card in iMessage, WhatsApp, Telegram, or X so your friend can back {opp}.
          </p>

          <div className="share-link-box" style={{ marginBottom: 14 }}>
            <span className="mono small break">{link}</span>
            <button
              type="button"
              className="btn primary small"
              onClick={() => {
                void navigator.clipboard?.writeText(link);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? "Copied!" : "Copy Link"}
            </button>
          </div>

          <ShareCardPanel
            compact
            input={{
              bet: previewBet,
              appOrigin: cfg.appOrigin,
              cluster: cfg.cluster,
              viewerAddress: user,
              txSig: created.sig,
            }}
          />
        </div>
      </Modal>
    );
  }

  const duelTotalPot = stakeMicro * 2n;
  const duelWinnerTakes = (duelTotalPot * 98n) / 100n;
  const lowBalance = Boolean(user && stakeMicro > 0n && balance < stakeMicro);

  const reviewTimingLabel =
    timingMode === "custom" && parsedCustomExpiry
      ? formatLocalSettlementPreview(parsedCustomExpiry).replace(/^Settles /, "")
      : DURATION_PRESETS.find((d) => d.secs === durationSecs)?.label ?? `${Math.round(durationSecs / 60)}m`;

  const stepBar = (
    <div className="wizard-steps" aria-label={`Step ${step} of 3`}>
      {[1, 2, 3].map((n) => (
        <div key={n} className={`wizard-step ${step === n ? "on" : step > n ? "done" : ""}`}>
          <span className="wizard-dot">{n}</span>
          <span>{n === 1 ? "Pick your prediction" : n === 2 ? "Format & stake" : "Review & create"}</span>
        </div>
      ))}
    </div>
  );

  const footerBar = (
    <>
      {err && <p className="error" style={{ margin: 0 }}>{err}</p>}
      <div className="modal-foot-actions">
        {step > 1 ? (
          <button type="button" className="btn" disabled={submitting} onClick={() => setStep((s) => (s - 1) as 1 | 2)}>
            Back
          </button>
        ) : (
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        )}

        {step < 3 ? (
          <button type="button" className="btn primary" onClick={goNext}>
            Continue
          </button>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={submitting || !user}
            onClick={() => void submitBet()}
          >
            {submitting ? "Creating…" : `Lock ${fmtUsdChip(stakeMicro)} & Create Prediction`}
          </button>
        )}
      </div>
    </>
  );

  return (
    <Modal
      title="New Prediction"
      onClose={onClose}
      className="modal-wide"
      headerExtra={stepBar}
      footer={footerBar}
    >
      {step === 1 && (
        <div className="wizard-body">
          <div className="choice-grid">
            <button
              type="button"
              aria-pressed={mode === "price"}
              className={`choice-card choice-card-mode ${mode === "price" ? "on" : ""}`}
              onClick={() => {
                setMode("price");
                setErr(null);
              }}
            >
              {mode === "price" && (
                <span className="choice-card-check" aria-hidden="true">✓</span>
              )}
              <strong className="choice-card-title">Predict a Live Price</strong>
              <span className="choice-card-desc muted small">
                Crypto, US stocks, gold &amp; more. Auto-settled from live market prices.
              </span>
            </button>
            <button
              type="button"
              aria-pressed={mode === "referee"}
              className={`choice-card choice-card-mode choice-card-inverted ${mode === "referee" ? "on" : ""}`}
              onClick={() => {
                setMode("referee");
                setErr(null);
              }}
            >
              {mode === "referee" && (
                <span className="choice-card-check" aria-hidden="true">✓</span>
              )}
              <strong className="choice-card-title">Predict Anything With Friends</strong>
              <span className="choice-card-desc small">
                Sports, fitness, group calls. Settled by handshake or a trusted referee.
              </span>
            </button>
          </div>

          {mode === "price" ? (
            <div className="wizard-section">
              <div className="cat-pills" role="tablist" aria-label="Market categories">
                {MARKET_CATS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={cat === c.id}
                    className={`cat-pill ${cat === c.id ? "on" : ""}`}
                    onClick={() => setCat(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <input
                className="input sans-input"
                placeholder="Search 115 live markets (SOL, BTC, NVDA, TSLA, GOLD…)"
                value={marketSearch}
                onChange={(e) => setMarketSearch(e.target.value)}
                style={{ marginBottom: 8 }}
              />
              <div className="market-chip-grid" role="listbox" aria-label="Select market">
                {filteredMarkets.map((m) => {
                  const p = price(m.symbol) ?? m.markPx;
                  const active = selectedSymbol === m.symbol;
                  return (
                    <button
                      key={m.symbol}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`market-chip ${active ? "on" : ""}`}
                      onClick={() => {
                        setSelectedSymbol(m.symbol);
                        setTargetPriceText(formatTargetDefault(p));
                      }}
                    >
                      <CoinIcon coin={m.symbol} logoUri={m.logoUri} size={20} />
                      <span className="market-chip-sym">{m.symbol}</span>
                      <span className="mono small muted">${fmtPx(p)}</span>
                      {active && <span className="market-chip-check" aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
                {filteredMarkets.length === 0 && (
                  <p className="muted small" style={{ margin: "6px 0" }}>
                    {markets.length === 0 ? "Loading live prices…" : "No markets match your search."}
                  </p>
                )}
              </div>

              <div className="grid2" style={{ marginTop: 12 }}>
                <div className="field">
                  <label>Will {selectedSymbol} finish…</label>
                  <div className="seg">
                    <button
                      type="button"
                      className={comparator === "gte" ? "on" : ""}
                      onClick={() => setComparator("gte")}
                    >
                      Above / Equal
                    </button>
                    <button
                      type="button"
                      className={comparator === "lt" ? "on" : ""}
                      onClick={() => setComparator("lt")}
                    >
                      Below
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="target-price-input">
                    Target price ($) {livePx > 0 ? `· now $${fmtPx(livePx)}` : ""}
                  </label>
                  <input
                    id="target-price-input"
                    className="input"
                    inputMode="decimal"
                    placeholder={formatTargetDefault(livePx) || "150"}
                    value={targetPriceText}
                    onChange={(e) => setTargetPriceText(e.target.value)}
                  />
                </div>
              </div>

              {renderTimingSection("When does it end?", false)}
            </div>
          ) : (
            <div className="wizard-section">
              <div className="field">
                <label htmlFor="friend-question-input">What are you predicting? (max 96 characters)</label>
                <input
                  id="friend-question-input"
                  className="input sans-input"
                  maxLength={96}
                  placeholder="Lakers win tonight"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                />
                <div className="row wrap" style={{ marginTop: 6 }}>
                  {FRIEND_IDEAS.map((idea) => (
                    <button
                      key={idea}
                      type="button"
                      className="chip-btn"
                      onClick={() => setCustomTitle(idea)}
                    >
                      {idea}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field" style={{ marginTop: 12 }}>
                <label>Trusted friend (Referee)</label>
                <p className="muted small" style={{ margin: "0 0 6px" }}>
                  Only steps in if you disagree — referees can&apos;t join the prediction.
                </p>
                <div className="seg" style={{ marginBottom: 8, maxWidth: 260 }}>
                  <button type="button" className={refCount === 1 ? "on" : ""} onClick={() => setRefCount(1)}>
                    1 Referee
                  </button>
                  <button type="button" className={refCount === 3 ? "on" : ""} onClick={() => setRefCount(3)}>
                    3 Referees (2 of 3)
                  </button>
                </div>
                {Array.from({ length: refCount }, (_, i) => (
                  <input
                    key={i}
                    className="input"
                    style={{ marginBottom: 6 }}
                    placeholder={`Referee #${i + 1} Solana wallet address`}
                    value={refInputs[i]}
                    onChange={(e) => {
                      const next: [string, string, string] = [...refInputs] as [string, string, string];
                      next[i] = e.target.value;
                      setRefInputs(next);
                    }}
                  />
                ))}
              </div>

              {renderTimingSection("When does the event end?", true)}

              <div className="field" style={{ marginTop: 8 }}>
                <label>Response timer if someone goes quiet</label>
                <div className="row wrap">
                  {FORFEIT_PRESETS.map((f) => (
                    <button
                      key={f.secs}
                      type="button"
                      className={`chip-btn ${forfeitSecs === f.secs ? "on" : ""}`}
                      onClick={() => setForfeitSecs(f.secs)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="wizard-body">
          <div className="field">
            <label>How do you want to play?</label>
            <div className="choice-grid">
              <button
                type="button"
                className={`choice-card ${format === "duel" ? "on" : ""}`}
                onClick={() => setFormat("duel")}
              >
                <strong>1-on-1 Matchup</strong>
                <span className="muted small">You put up a stake; one friend matches the exact other side.</span>
              </button>
              <button
                type="button"
                className={`choice-card ${format === "group" ? "on" : ""}`}
                onClick={() => setFormat("group")}
              >
                <strong>Group Pool</strong>
                <span className="muted small">Anyone in your group chat can back YES or NO for any stake ($1+).</span>
              </button>
            </div>
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <label>Which side are you calling?</label>
            <div className="side-pick-grid">
              <button
                type="button"
                className={`side-pick yes ${creatorSide === "yes" ? "on" : ""}`}
                onClick={() => setCreatorSide("yes")}
              >
                <strong>Predict YES</strong>
                <span className="small">It happens</span>
              </button>
              <button
                type="button"
                className={`side-pick no ${creatorSide === "no" ? "on" : ""}`}
                onClick={() => setCreatorSide("no")}
              >
                <strong>Predict NO</strong>
                <span className="small">It doesn&apos;t happen</span>
              </button>
            </div>
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <div className="row between">
              <label htmlFor="bet-amount-input">Your stake ($)</label>
              {user && <span className="muted small">Balance: ${fmtUsdc(balance)}</span>}
            </div>
            <div className="row wrap" style={{ marginBottom: 8 }}>
              {STAKE_CHIPS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className={`chip-btn ${stakeText === String(amt) ? "on" : ""}`}
                  onClick={() => setStakeText(String(amt))}
                >
                  ${amt}
                </button>
              ))}
            </div>
            <input
              id="bet-amount-input"
              className="input"
              inputMode="decimal"
              placeholder="10"
              value={stakeText}
              onChange={(e) => setStakeText(e.target.value)}
            />
          </div>

          {cfg.cluster === "devnet" && (!user || lowBalance || balance === 0n) && (
            <div className="faucet-inline">
              <div>
                <strong>Need play dollars?</strong>
                <p className="muted small" style={{ margin: "2px 0 0" }}>
                  Get $1,000 free Devnet play dollars in 1 click.
                </p>
              </div>
              {user ? (
                <button
                  type="button"
                  className="btn small primary"
                  disabled={faucetBusy}
                  onClick={() => void claimFreeDollars()}
                >
                  {faucetBusy ? "Sending…" : "Get $1,000 free"}
                </button>
              ) : (
                wallets[0] && (
                  <button
                    type="button"
                    className="btn small primary"
                    disabled={connecting}
                    onClick={() => void connect(wallets[0])}
                  >
                    Connect wallet
                  </button>
                )
              )}
            </div>
          )}
          {faucetMsg && (
            <p className={faucetMsg.kind === "ok" ? "success-box" : "error"} style={{ marginTop: 8 }}>
              {faucetMsg.text}
            </p>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="wizard-body">
          <div className="review-card">
            <div className="row between wrap" style={{ marginBottom: 6 }}>
              <span className="pill pill-brand">{format === "duel" ? "1-on-1 Matchup" : "Group Pool"}</span>
              <span className="pill pill-plain">
                {mode === "price" ? "Live Price (Auto)" : "Trusted Friend (Referee)"}
              </span>
            </div>
            <h3 style={{ margin: "6px 0 10px", fontSize: 18 }}>{computedTitle}</h3>
            <p className="review-summary">
              {format === "duel"
                ? `You're backing ${creatorSide.toUpperCase()} with ${fmtUsdChip(stakeMicro)}. Winner takes ${fmtUsdChip(duelWinnerTakes)} (2% fee). Unmatched predictions refund 99%. If your call misses, you still mine HLO.`
                : `You're starting a Group Pool with ${fmtUsdChip(stakeMicro)} on ${creatorSide.toUpperCase()}. Winning side splits 98% of the pot (2% fee). One-sided pools refund 99%. Missed calls mine HLO.`}
            </p>
            <div className="stat">
              <span className="k">Your call</span>
              <span className={`v ${creatorSide === "yes" ? "up" : "down"}`}>{creatorSide.toUpperCase()}</span>
            </div>
            <div className="stat">
              <span className="k">Your stake</span>
              <span className="v">{fmtUsdChip(stakeMicro)}</span>
            </div>
            <div className="stat">
              <span className="k">Ends</span>
              <span className="v">{reviewTimingLabel}</span>
            </div>
            <div className="stat">
              <span className="k">Settles via</span>
              <span className="v">{mode === "price" ? `Live ${selectedSymbol} price` : `${refCount} locked referee${refCount > 1 ? "s" : ""}`}</span>
            </div>
          </div>

          {!user && (
            <div className="faucet-inline" style={{ marginTop: 12 }}>
              <span>Connect your Solana wallet to lock in this prediction.</span>
              {wallets.length > 0 ? (
                <button
                  type="button"
                  className="btn small primary"
                  disabled={connecting}
                  onClick={() => void connect(wallets[0])}
                >
                  Connect {wallets[0].name}
                </button>
              ) : (
                <span className="muted small">Install Solflare or Phantom</span>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
