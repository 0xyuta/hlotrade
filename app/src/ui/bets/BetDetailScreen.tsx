import { useEffect, useState } from "react";
import { address } from "@solana/kit";
import { betShareUrl, fmtTimeLeft, fmtUsdChip, useBetDetail, usePlayDollars, type BetView } from "../../bets/useBets";
import { useConfig } from "../../config/context";
import { usePhoenix } from "../../phoenix/PhoenixProvider";
import {
  BET_ACTION_CU,
  buildClaimPayoutIx,
  buildFinalizeSilenceForfeitIx,
  buildJoinBetIx,
  buildProposeOutcomeIx,
  buildRefereeVoteIx,
  buildRespondOutcomeIx,
  buildTriggerRefundIx,
  isBetRefundEligible,
  SIDE_NO,
  SIDE_YES,
} from "../../solana/betsProgram";
import { solscanUrl } from "../../solana/hloProgram";
import { useSession } from "../../wallet/session";
import { friendlySolanaError } from "../../wallet/tx";
import { fmtPx, fmtUsdc, shortAddr } from "../format";
import { ShareCardPanel } from "./ShareCardPanel";

const GROUP_CHIPS = [5, 10, 25, 50] as const;

export function currentStage(
  bet: BetView,
  nowSec: number,
  opts?: { canWithdrawPayout?: boolean; viewerClaimed?: boolean },
): 0 | 1 | 2 | 3 | 4 {
  if (bet.status === "settled" || bet.status === "refunded") {
    const relevantPositions = bet.positions.filter(
      (p) => bet.status === "refunded" || p.side === bet.winningSide,
    );
    const allPositionsClaimed = relevantPositions.length > 0 && relevantPositions.every((p) => p.claimed);
    const poolFullyPaid = bet.payoutPool > 0n && bet.totalPaidOut >= bet.payoutPool;
    const paidOut =
      !opts?.canWithdrawPayout && (poolFullyPaid || allPositionsClaimed || Boolean(opts?.viewerClaimed));
    return paidOut ? 4 : 3;
  }
  if (bet.status === "proposed" || bet.status === "disputed" || nowSec >= bet.expiryTime) return 2;
  if (bet.status === "locked" || (bet.yesTotal > 0n && bet.noTotal > 0n)) return 1;
  return 0;
}

function statusPillInfo(bet: BetView, nowSec: number): { cls: string; text: string } {
  if (bet.status === "settled") {
    return { cls: "pill-good", text: `${bet.winningSide.toUpperCase()} won` };
  }
  if (bet.status === "refunded") {
    return { cls: "pill-plain", text: "Refunded (99% back)" };
  }
  if (bet.status === "disputed") {
    return { cls: "pill-wait", text: "Waiting on referee" };
  }
  if (bet.status === "proposed") {
    return { cls: "pill-wait", text: `Proposed: ${bet.proposedOutcome.toUpperCase()} won` };
  }
  if (bet.status === "locked" || nowSec >= bet.lockTime) {
    return { cls: "pill-brand", text: nowSec >= bet.expiryTime ? "Checking result" : "Locked in" };
  }
  return { cls: "pill-good", text: "Open to join" };
}

export function BetDetailScreen({
  betId,
  onBack,
}: {
  betId: bigint;
  onBack(): void;
}) {
  const cfg = useConfig();
  const { session, wallets, connect, connecting, sendIxs } = useSession();
  const { price } = usePhoenix();
  const user = session.kind === "wallet" ? session.address : null;

  const { bet, betsConfig, loading, error, reload } = useBetDetail(betId);
  const { balance, faucetBusy, faucetMsg, claimFreeDollars, reload: reloadBalance } = usePlayDollars(user);

  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [groupSide, setGroupSide] = useState<"yes" | "no">("yes");
  const [groupAmt, setGroupAmt] = useState("10");
  const [proposeSide, setProposeSide] = useState<"yes" | "no">("yes");
  const [proofLink, setProofLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<{
    kind: "ok" | "err";
    text: string;
    sig?: string;
    joinedSide?: "yes" | "no";
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  async function runTx(label: string, fn: () => Promise<string>, joinedSide?: "yes" | "no") {
    setBusy(true);
    setActionMsg(null);
    try {
      const sig = await fn();
      setActionMsg({ kind: "ok", text: label, sig, joinedSide });
      await Promise.all([reload(), reloadBalance()]);
    } catch (e) {
      setActionMsg({ kind: "err", text: friendlySolanaError(e) });
    } finally {
      setBusy(false);
    }
  }

  if (loading && !bet) {
    return (
      <section className="detail-wrap">
        <button type="button" className="btn small" onClick={onBack}>
          ← All predictions
        </button>
        <div className="card" style={{ marginTop: 14 }}>
          <p className="muted" style={{ margin: 0 }}>Loading prediction #{betId.toString()}…</p>
        </div>
      </section>
    );
  }

  if (!bet) {
    return (
      <section className="detail-wrap">
        <button type="button" className="btn small" onClick={onBack}>
          ← All predictions
        </button>
        <div className="card" style={{ marginTop: 14 }}>
          <h2 className="card-h">Prediction not found</h2>
          <p className="muted">{error ?? "We couldn't find this prediction on Devnet."}</p>
          <button type="button" className="btn primary" onClick={onBack}>
            Back to all predictions
          </button>
        </div>
      </section>
    );
  }

  const feeRecipient = betsConfig?.feeRecipient ?? address(cfg.builder);
  const myPosition = user ? bet.positions.find((p) => p.user === user) ?? null : null;
  const refIdx = user ? bet.referees.indexOf(user) : -1;
  const isReferee = refIdx >= 0;
  const refAlreadyVoted = isReferee && bet.refereeVotes[refIdx] !== "none";

  const isOpenWindow = bet.status === "open" && nowSec < bet.lockTime;
  const oppSide: "yes" | "no" = bet.creatorSide === "yes" ? "no" : "yes";
  const canJoinDuel =
    bet.format === "duel" && isOpenWindow && !myPosition && !isReferee && (!user || user !== bet.creator);
  const canJoinGroup = bet.format === "group" && isOpenWindow && !myPosition && !isReferee;

  const groupAmtNum = Number(groupAmt.trim());
  const groupMicro = Number.isFinite(groupAmtNum) && groupAmtNum >= 1 ? BigInt(Math.round(groupAmtNum * 1_000_000)) : 0n;
  const neededStake = bet.format === "duel" ? bet.duelStake : groupMicro;
  const lowBalance = Boolean(user && neededStake > 0n && balance < neededStake);

  const yesPct = bet.totalPot > 0n ? Number((bet.yesTotal * 100n) / bet.totalPot) : 50;
  const canWithdrawPayout =
    Boolean(myPosition && !myPosition.claimed) &&
    (bet.status === "refunded" || (bet.status === "settled" && myPosition!.side === bet.winningSide));
  const stage = currentStage(bet, nowSec, {
    canWithdrawPayout,
    viewerClaimed: Boolean(myPosition?.claimed),
  });
  const statusPill = statusPillInfo(bet, nowSec);

  const shareUrl = betShareUrl(cfg.appOrigin, bet.betId);
  const liveMarketPx = bet.mode === "price" && bet.marketSymbol ? price(bet.marketSymbol) : null;

  // Contextual settlement flags
  const hasBothSides = bet.yesTotal > 0n && bet.noTotal > 0n;
  const canPropose =
    bet.mode === "referee" &&
    Boolean(myPosition) &&
    (bet.status === "open" || bet.status === "locked") &&
    hasBothSides &&
    nowSec >= bet.expiryTime;

  const isTwoParty = bet.yesCount === 1 && bet.noCount === 1;
  const canConfirmProposal =
    bet.mode === "referee" &&
    bet.status === "proposed" &&
    isTwoParty &&
    Boolean(myPosition) &&
    myPosition!.side !== bet.proposerSide &&
    user !== bet.proposer;

  const canDisputeProposal =
    bet.mode === "referee" &&
    bet.status === "proposed" &&
    Boolean(myPosition) &&
    user !== bet.proposer;

  const forfeitDeadline = bet.proposedAt + bet.forfeitWindowSecs;
  const canFinalizeSilence =
    bet.mode === "referee" &&
    bet.status === "proposed" &&
    bet.proposedAt > 0 &&
    nowSec >= forfeitDeadline;

  const isMultiParty = bet.yesCount > 1 || bet.noCount > 1;
  const canRefereeVote =
    bet.mode === "referee" &&
    isReferee &&
    !refAlreadyVoted &&
    hasBothSides &&
    (bet.status === "disputed" ||
      (isMultiParty && nowSec >= bet.expiryTime && (bet.status === "open" || bet.status === "locked" || bet.status === "proposed")));

  const refundEligible = bet.raw ? isBetRefundEligible(bet.raw, BigInt(nowSec)) : false;

  const tweetText = encodeURIComponent(
    bet.status === "settled"
      ? `${bet.winningSide.toUpperCase()} won "${bet.title}" (${fmtUsdChip(bet.totalPot)} pot) on HLO! Win the pot, or mine HLO. ${shareUrl}`
      : `Join this prediction on HLO: "${bet.title}" (${fmtUsdChip(bet.totalPot)} pot). Win the pot, or mine HLO! ${shareUrl}`,
  );

  return (
    <section className="detail-wrap">
      <div className="row between wrap" style={{ marginBottom: 12 }}>
        <button type="button" className="btn small" onClick={onBack}>
          ← All predictions
        </button>
        <div className="row">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void navigator.clipboard?.writeText(shareUrl);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? "Link Copied!" : "Send Link to Friend"}
          </button>
          <a
            className="btn small"
            href={`https://x.com/intent/tweet?text=${tweetText}`}
            target="_blank"
            rel="noreferrer"
          >
            Share on X
          </a>
        </div>
      </div>

      <article className="card detail-hero-card">
        <div className="row between wrap" style={{ marginBottom: 10 }}>
          <div className="row wrap">
            <span className="pill pill-brand">{bet.format === "duel" ? "1-on-1 Matchup" : "Group Pool"}</span>
            <span className="pill pill-plain">
              {bet.mode === "price" ? `Live Price · ${bet.marketSymbol}` : "With Friends"}
            </span>
          </div>
          <span className={`pill ${statusPill.cls}`}>{statusPill.text}</span>
        </div>

        <h1 className="detail-title">{bet.title}</h1>

        <p className="detail-matchup">
          {bet.format === "duel" ? (
            bet.duelCounterparty ? (
              <>
                <strong>{shortAddr(bet.creator)}</strong> backed{" "}
                <span className={bet.creatorSide === "yes" ? "up-tag" : "down-tag"}>{bet.creatorSide.toUpperCase()}</span>{" "}
                vs <strong>{shortAddr(bet.duelCounterparty)}</strong> on{" "}
                <span className={oppSide === "yes" ? "up-tag" : "down-tag"}>{oppSide.toUpperCase()}</span> ·{" "}
                <strong>{fmtUsdChip(bet.totalPot)} total pot</strong>
              </>
            ) : (
              <>
                Creator backed{" "}
                <span className={bet.creatorSide === "yes" ? "up-tag" : "down-tag"}>{bet.creatorSide.toUpperCase()}</span>{" "}
                with <strong>{fmtUsdChip(bet.duelStake)}</strong> — waiting for a friend to back{" "}
                <strong>{oppSide.toUpperCase()}</strong>!
              </>
            )
          ) : (
            <>
              <strong>{fmtUsdChip(bet.totalPot)} pot</strong> across {bet.yesCount + bet.noCount}{" "}
              {bet.yesCount + bet.noCount === 1 ? "person" : "people"} · Winning side splits 98% · Missed calls mine HLO.
            </>
          )}
        </p>

        {bet.mode === "price" && (
          <div className="price-callout">
            <span>
              Goal: <strong>{bet.marketSymbol}</strong> {bet.comparator === "gte" ? "at or above" : "below"}{" "}
              <strong className="mono">${fmtPx(Number(bet.targetPrice1e6) / 1e6)}</strong>
            </span>
            {bet.settledPrice1e6 > 0n ? (
              <span className="mono">Final price: ${fmtPx(Number(bet.settledPrice1e6) / 1e6)}</span>
            ) : liveMarketPx !== null ? (
              <span className="mono muted">Live now: ${fmtPx(liveMarketPx)}</span>
            ) : null}
          </div>
        )}

        <div className="bet-bar-wrap" style={{ marginTop: 14 }}>
          <div className="row between small" style={{ marginBottom: 6 }}>
            <span className="yes-label">
              YES · {fmtUsdChip(bet.yesTotal)} ({bet.yesCount})
            </span>
            <span className="no-label">
              NO · {fmtUsdChip(bet.noTotal)} ({bet.noCount})
            </span>
          </div>
          <div className="bet-bar" role="img" aria-label={`${yesPct}% YES, ${100 - yesPct}% NO`}>
            <div className="bet-bar-yes" style={{ width: `${yesPct}%` }} />
          </div>
        </div>

        {/* Plain-English 4-step tracker */}
        <ol className="step-track" aria-label="Prediction progress">
          {["Waiting for Friend", "Locked In", "Checking Result", "Paid Out"].map((label, i) => (
            <li key={label} className={stage > i ? "done" : stage === i ? "on" : ""}>
              <span className="step-num">{stage > i ? "✓" : i + 1}</span>
              <span>{label}</span>
            </li>
          ))}
        </ol>

        <div className="row between wrap small muted" style={{ marginTop: 10 }}>
          <span>
            {bet.status === "open" && nowSec < bet.lockTime
              ? `Join window: ${fmtTimeLeft(bet.lockTime, nowSec)}`
              : `Result time: ${fmtTimeLeft(bet.expiryTime, nowSec)}`}
          </span>
          <span>2% fee on finished predictions · missed calls mine HLO</span>
        </div>
      </article>

      {/* Primary Action Card */}
      <section className="card action-card">
        {canJoinDuel && (
          <div>
            <h2 className="card-h">Take the other side</h2>
            <p className="card-sub">
              Match {fmtUsdChip(bet.duelStake)} on <strong>{oppSide.toUpperCase()}</strong>. Winner takes{" "}
              <strong>{fmtUsdChip((bet.duelStake * 2n * 98n) / 100n)}</strong> automatically — and if your call misses, you mine HLO.
            </p>
            {!user ? (
              <div className="row wrap">
                {wallets.length > 0 ? (
                  wallets.map((w) => (
                    <button
                      key={w.name}
                      type="button"
                      className="btn primary wide"
                      disabled={connecting}
                      onClick={() => void connect(w)}
                    >
                      Connect {w.name} to Back {oppSide.toUpperCase()} ({fmtUsdChip(bet.duelStake)})
                    </button>
                  ))
                ) : (
                  <p className="note" style={{ margin: 0, width: "100%" }}>
                    Install Solflare or Phantom (on Devnet) to join this matchup.
                  </p>
                )}
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className={`btn wide ${oppSide === "yes" ? "btn-yes" : "btn-no"}`}
                  disabled={busy || lowBalance}
                  onClick={() =>
                    void runTx(
                      `You're in on ${oppSide.toUpperCase()}!`,
                      async () => {
                        const ix = await buildJoinBetIx({
                          user: address(user),
                          usdcMint: address(cfg.usdcMint),
                          programId: address(cfg.betsProgramId),
                          betId: bet.betId,
                          side: oppSide === "yes" ? SIDE_YES : SIDE_NO,
                          amount: bet.duelStake,
                        });
                        return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                      },
                      oppSide,
                    )
                  }
                >
                  {busy ? "Locking in…" : `Back ${oppSide.toUpperCase()} (${fmtUsdChip(bet.duelStake)})`}
                </button>
              </>
            )}
          </div>
        )}

        {canJoinGroup && (
          <div>
            <h2 className="card-h">Join this group pool</h2>
            <p className="card-sub">Predict YES or NO and choose your stake ($1 minimum).</p>
            <div className="side-pick-grid" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`side-pick yes ${groupSide === "yes" ? "on" : ""}`}
                onClick={() => setGroupSide("yes")}
              >
                <strong>Predict YES</strong>
              </button>
              <button
                type="button"
                className={`side-pick no ${groupSide === "no" ? "on" : ""}`}
                onClick={() => setGroupSide("no")}
              >
                <strong>Predict NO</strong>
              </button>
            </div>
            <div className="row wrap" style={{ marginBottom: 8 }}>
              {GROUP_CHIPS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className={`chip-btn ${groupAmt === String(amt) ? "on" : ""}`}
                  onClick={() => setGroupAmt(String(amt))}
                >
                  ${amt}
                </button>
              ))}
            </div>
            <div className="row" style={{ marginBottom: 10 }}>
              <input
                className="input"
                inputMode="decimal"
                aria-label="Prediction stake in dollars"
                placeholder="10"
                value={groupAmt}
                onChange={(e) => setGroupAmt(e.target.value)}
              />
            </div>
            {!user ? (
              wallets[0] ? (
                <button
                  type="button"
                  className="btn primary wide"
                  disabled={connecting}
                  onClick={() => void connect(wallets[0])}
                >
                  Connect {wallets[0].name} to Predict
                </button>
              ) : (
                <p className="note" style={{ margin: 0 }}>Install Solflare or Phantom to join this pool.</p>
              )
            ) : (
              <button
                type="button"
                className={`btn wide ${groupSide === "yes" ? "btn-yes" : "btn-no"}`}
                disabled={busy || groupMicro < 1_000_000n || lowBalance}
                onClick={() =>
                  void runTx(
                    `Predicted ${groupSide.toUpperCase()} with ${fmtUsdChip(groupMicro)}!`,
                    async () => {
                      const ix = await buildJoinBetIx({
                        user: address(user),
                        usdcMint: address(cfg.usdcMint),
                        programId: address(cfg.betsProgramId),
                        betId: bet.betId,
                        side: groupSide === "yes" ? SIDE_YES : SIDE_NO,
                        amount: groupMicro,
                      });
                      return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                    },
                    groupSide,
                  )
                }
              >
                {busy
                  ? "Joining pool…"
                  : `Predict ${groupSide.toUpperCase()} (${groupMicro >= 1_000_000n ? fmtUsdChip(groupMicro) : "$1+"})`}
              </button>
            )}
          </div>
        )}

        {/* Inline Free Play Dollars helper whenever user needs balance to join */}
        {cfg.cluster === "devnet" && (canJoinDuel || canJoinGroup) && user && (lowBalance || balance === 0n) && (
          <div className="faucet-inline" style={{ marginTop: 12 }}>
            <div>
              <strong>Balance: ${fmtUsdc(balance)}</strong>
              <p className="muted small" style={{ margin: "2px 0 0" }}>
                Need play dollars? Claim $1,000 free on Devnet.
              </p>
            </div>
            <button
              type="button"
              className="btn small primary"
              disabled={faucetBusy}
              onClick={() => void claimFreeDollars()}
            >
              {faucetBusy ? "Sending…" : "Get Free $1,000 Play Dollars"}
            </button>
          </div>
        )}
        {faucetMsg && (
          <p className={faucetMsg.kind === "ok" ? "success-box" : "error"} style={{ marginTop: 10 }}>
            {faucetMsg.text}
          </p>
        )}

        {/* My position status banner */}
        {myPosition && (
          <div className="my-pos-box">
            <span>
              Your position:{" "}
              <strong className={myPosition.side === "yes" ? "up-tag" : "down-tag"}>
                {myPosition.side.toUpperCase()} · {fmtUsdChip(myPosition.amount)}
              </strong>
            </span>
            {bet.status === "settled" && (
              <span className="small">
                {myPosition.side === bet.winningSide
                  ? myPosition.claimed
                    ? "Payout sent to your wallet!"
                    : "You won! Ready to withdraw."
                  : "Missed the call — your HLO rewards are mining in the current epoch."}
              </span>
            )}
          </div>
        )}

        {/* Mode B: Claim We Won (propose_outcome) */}
        {canPropose && user && (
          <div className="settle-box">
            <h3 className="card-h">Event ended — report the result</h3>
            <p className="card-sub">
              Pick the winning side and optionally paste a proof link. If the other side agrees (or doesn&apos;t respond), the pot pays out automatically.
            </p>
            <div className="side-pick-grid" style={{ marginBottom: 8 }}>
              <button
                type="button"
                className={`side-pick yes ${proposeSide === "yes" ? "on" : ""}`}
                onClick={() => setProposeSide("yes")}
              >
                <strong>YES Won</strong>
              </button>
              <button
                type="button"
                className={`side-pick no ${proposeSide === "no" ? "on" : ""}`}
                onClick={() => setProposeSide("no")}
              >
                <strong>NO Won</strong>
              </button>
            </div>
            <input
              className="input sans-input"
              placeholder="Optional proof link (box score, photo URL, post…)"
              maxLength={128}
              value={proofLink}
              onChange={(e) => setProofLink(e.target.value)}
              style={{ marginBottom: 10 }}
            />
            <button
              type="button"
              className="btn primary wide"
              disabled={busy}
              onClick={() =>
                void runTx("Result submitted! Waiting for confirmation.", async () => {
                  const ix = await buildProposeOutcomeIx({
                    proposer: address(user),
                    programId: address(cfg.betsProgramId),
                    betId: bet.betId,
                    outcome: proposeSide === "yes" ? SIDE_YES : SIDE_NO,
                    proofUrl: proofLink.trim(),
                  });
                  return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                })
              }
            >
              {busy ? "Submitting…" : "Claim We Won"}
            </button>
          </div>
        )}

        {/* Mode B: Confirm or Disagree with proposal */}
        {(canConfirmProposal || canDisputeProposal) && user && (
          <div className="settle-box">
            <h3 className="card-h">
              Result proposed: {bet.proposedOutcome.toUpperCase()} won
            </h3>
            {bet.proofUrl && (
              <p className="small" style={{ margin: "0 0 8px" }}>
                Proof:{" "}
                <a href={bet.proofUrl} target="_blank" rel="noreferrer">
                  {bet.proofUrl}
                </a>
              </p>
            )}
            <p className="card-sub">
              {canConfirmProposal
                ? "Agree to pay out immediately, or disagree to send it to your trusted referee."
                : "If you disagree with this result, ask your trusted referee to decide."}
            </p>
            <div className="row wrap">
              {canConfirmProposal && (
                <button
                  type="button"
                  className="btn btn-yes"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() =>
                    void runTx("Result confirmed! Payout unlocked.", async () => {
                      const ix = await buildRespondOutcomeIx({
                        responder: address(user),
                        feeRecipient,
                        usdcMint: address(cfg.usdcMint),
                        programId: address(cfg.betsProgramId),
                        betId: bet.betId,
                        agree: true,
                      });
                      return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                    })
                  }
                >
                  Confirm Result
                </button>
              )}
              {canDisputeProposal && (
                <button
                  type="button"
                  className="btn btn-no"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() =>
                    void runTx("Sent to your referee to decide.", async () => {
                      const ix = await buildRespondOutcomeIx({
                        responder: address(user),
                        feeRecipient,
                        usdcMint: address(cfg.usdcMint),
                        programId: address(cfg.betsProgramId),
                        betId: bet.betId,
                        agree: false,
                      });
                      return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                    })
                  }
                >
                  Disagree — Ask Referee
                </button>
              )}
            </div>
          </div>
        )}

        {/* Mode B: Claim Win (No Response) */}
        {canFinalizeSilence && user && (
          <div className="settle-box">
            <h3 className="card-h">No response within the timer</h3>
            <p className="card-sub">
              The response window ended with no disagreement. Finalize the result for{" "}
              <strong>{bet.proposedOutcome.toUpperCase()}</strong> now.
            </p>
            <button
              type="button"
              className="btn primary wide"
              disabled={busy}
              onClick={() =>
                void runTx("Prediction finalized! Payout unlocked.", async () => {
                  const ix = await buildFinalizeSilenceForfeitIx({
                    feeRecipient,
                    usdcMint: address(cfg.usdcMint),
                    programId: address(cfg.betsProgramId),
                    betId: bet.betId,
                  });
                  return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                })
              }
            >
              Claim Win (No Response)
            </button>
          </div>
        )}

        {/* Mode B: Referee Decision */}
        {canRefereeVote && user && (
          <div className="settle-box">
            <h3 className="card-h">Referee Decision</h3>
            <p className="card-sub">
              You are a locked referee for this prediction. Pick the true outcome below.
            </p>
            <div className="row wrap">
              <button
                type="button"
                className="btn btn-yes"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() =>
                  void runTx("Referee vote recorded for YES.", async () => {
                    const ix = await buildRefereeVoteIx({
                      referee: address(user),
                      feeRecipient,
                      usdcMint: address(cfg.usdcMint),
                      programId: address(cfg.betsProgramId),
                      betId: bet.betId,
                      outcome: SIDE_YES,
                    });
                    return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                  })
                }
              >
                YES Wins
              </button>
              <button
                type="button"
                className="btn btn-no"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() =>
                  void runTx("Referee vote recorded for NO.", async () => {
                    const ix = await buildRefereeVoteIx({
                      referee: address(user),
                      feeRecipient,
                      usdcMint: address(cfg.usdcMint),
                      programId: address(cfg.betsProgramId),
                      betId: bet.betId,
                      outcome: SIDE_NO,
                    });
                    return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                  })
                }
              >
                NO Wins
              </button>
            </div>
          </div>
        )}

        {/* Refund eligible */}
        {refundEligible && user && (
          <div className="settle-box">
            <h3 className="card-h">Refund available</h3>
            <p className="card-sub">
              Nobody took the other side in time (or the timer expired). Trigger a 99% refund back to everyone who joined.
            </p>
            <button
              type="button"
              className="btn wide"
              disabled={busy}
              onClick={() =>
                void runTx("Refund triggered! 99% ready to withdraw.", async () => {
                  const ix = await buildTriggerRefundIx({
                    feeRecipient,
                    usdcMint: address(cfg.usdcMint),
                    programId: address(cfg.betsProgramId),
                    betId: bet.betId,
                  });
                  return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                })
              }
            >
              Refund Prediction
            </button>
          </div>
        )}

        {/* Withdraw Payout */}
        {canWithdrawPayout && user && (
          <div className="settle-box">
            <h3 className="card-h">
              {bet.status === "refunded" ? "Your refund is ready" : "You won — withdraw your payout!"}
            </h3>
            <button
              type="button"
              className="btn primary wide"
              disabled={busy}
              onClick={() =>
                void runTx("Payout sent to your wallet!", async () => {
                  const ix = await buildClaimPayoutIx({
                    payer: address(user),
                    recipient: address(user),
                    usdcMint: address(cfg.usdcMint),
                    programId: address(cfg.betsProgramId),
                    betId: bet.betId,
                  });
                  return sendIxs([ix], { computeUnits: BET_ACTION_CU });
                })
              }
            >
              {busy ? "Withdrawing…" : "Withdraw Payout"}
            </button>
          </div>
        )}

        {/* Waiting state message when user already created a 1-on-1 bet and awaits friend */}
        {!canJoinDuel &&
          !canJoinGroup &&
          !canPropose &&
          !canConfirmProposal &&
          !canDisputeProposal &&
          !canFinalizeSilence &&
          !canRefereeVote &&
          !refundEligible &&
          !canWithdrawPayout && (
            <p className="muted" style={{ margin: 0 }}>
              {bet.status === "open" && user === bet.creator
                ? "Your prediction is live! Send the link above to your friend so they can take the other side."
                : bet.status === "locked"
                  ? bet.mode === "price"
                    ? "Both sides are locked in. This prediction settles automatically when the timer ends."
                    : "Both sides are locked in. Once the event finishes, report the result here."
                  : bet.status === "settled"
                    ? `Finished! ${bet.winningSide.toUpperCase()} won the ${fmtUsdChip(bet.totalPot)} pot. Missed calls mine HLO rewards.`
                    : bet.status === "refunded"
                      ? "This prediction was refunded (99% returned to participants)."
                      : isReferee && refAlreadyVoted
                        ? "Thanks for voting! Waiting for the rest of the referee panel."
                        : "Waiting on the next step."}
            </p>
          )}

        {actionMsg && (() => {
          const isFinished = bet.status === "settled" || bet.status === "refunded";
          const displayText =
            isFinished && actionMsg.kind === "ok" && actionMsg.joinedSide
              ? `You backed ${actionMsg.joinedSide.toUpperCase()}`
              : actionMsg.text;
          return (
            <p className={actionMsg.kind === "ok" ? "success-box" : "error"} style={{ marginTop: 12, marginBottom: 0 }}>
              {displayText}
              {actionMsg.sig && (
                <>
                  {" · "}
                  <a href={solscanUrl(cfg.cluster, "tx", actionMsg.sig)} target="_blank" rel="noreferrer">
                    View receipt
                  </a>
                </>
              )}
            </p>
          );
        })()}
      </section>

      {/* Shareable Challenge / Result PNG Receipt Card */}
      <ShareCardPanel
        input={{
          bet,
          appOrigin: cfg.appOrigin,
          cluster: cfg.cluster,
          viewerAddress: user,
          txSig: actionMsg?.kind === "ok" ? actionMsg.sig : null,
        }}
      />

      {/* Collapsible On-Chain Proof & Details drawer for judges */}
      <details className="card proof-drawer">
        <summary className="proof-summary">On-Chain Proof &amp; Details</summary>
        <div className="proof-body">
          <div className="stat">
            <span className="k">Prediction ID</span>
            <span className="v">#{bet.betId.toString()}</span>
          </div>
          {bet.pubkey && (
            <div className="stat">
              <span className="k">Prediction account</span>
              <span className="v">
                <a href={solscanUrl(cfg.cluster, "account", bet.pubkey)} target="_blank" rel="noreferrer">
                  {shortAddr(bet.pubkey)}
                </a>
              </span>
            </div>
          )}
          {bet.escrowVault && (
            <div className="stat">
              <span className="k">Escrow account</span>
              <span className="v">
                <a href={solscanUrl(cfg.cluster, "account", bet.escrowVault)} target="_blank" rel="noreferrer">
                  {shortAddr(bet.escrowVault)}
                </a>
              </span>
            </div>
          )}
          <div className="stat">
            <span className="k">Program</span>
            <span className="v">
              <a href={solscanUrl(cfg.cluster, "account", cfg.betsProgramId)} target="_blank" rel="noreferrer">
                {shortAddr(cfg.betsProgramId)}
              </a>
            </span>
          </div>
          {bet.mode === "price" && (
            <div className="stat">
              <span className="k">Price feed rule</span>
              <span className="v">
                {bet.marketSymbol} {bet.comparator === "gte" ? "≥" : "<"} ${fmtPx(Number(bet.targetPrice1e6) / 1e6)}
              </span>
            </div>
          )}
          {bet.mode === "referee" && bet.referees.length > 0 && (
            <div className="stat">
              <span className="k">Locked referees</span>
              <span className="v mono">{bet.referees.map(shortAddr).join(", ")}</span>
            </div>
          )}
          {bet.positions.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div className="muted small" style={{ marginBottom: 6 }}>Participants ({bet.positions.length})</div>
              {bet.positions.map((p) => (
                <div key={p.user} className="stat">
                  <span className="k mono">
                    <a href={solscanUrl(cfg.cluster, "account", p.user)} target="_blank" rel="noreferrer">
                      {shortAddr(p.user)}
                    </a>
                  </span>
                  <span className="v">
                    {p.side.toUpperCase()} · {fmtUsdChip(p.amount)} {p.claimed ? "(paid)" : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
