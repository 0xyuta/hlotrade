import { useCallback, useEffect, useState } from "react";
import { createSolanaRpc } from "@solana/kit";
import { useConfig } from "../config/context";
import {
  betStatusLabel,
  COMP_GTE,
  fetchAllBetsRpc,
  fetchBetByIdRpc,
  fetchBetPositionsRpc,
  fetchBetsConfig,
  fetchUserUsdcBalance,
  FORMAT_DUEL_1V1,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
  ZERO_ADDRESS,
  type BetAccountData,
  type BetPositionData,
  type BetsConfigData,
  type BetStatusLabel,
} from "../solana/betsProgram";
import { confirmSignature } from "../wallet/tx";

export interface BetPositionView {
  user: string;
  side: "yes" | "no";
  amount: bigint;
  claimed: boolean;
}

export interface BetView {
  betId: bigint;
  pubkey: string;
  escrowVault: string;
  creator: string;
  format: "duel" | "group";
  mode: "price" | "referee";
  status: BetStatusLabel;
  statusCode: number;
  title: string;
  marketSymbol: string;
  targetPrice1e6: bigint;
  comparator: "gte" | "lt";
  settledPrice1e6: bigint;
  settledPriceTs: number;
  duelStake: bigint;
  lockTime: number;
  expiryTime: number;
  forfeitWindowSecs: number;
  refereeTimeoutSecs: number;
  referees: string[];
  refereeVotes: ("none" | "yes" | "no")[];
  yesTotal: bigint;
  noTotal: bigint;
  totalPot: bigint;
  yesCount: number;
  noCount: number;
  duelCounterparty: string | null;
  creatorSide: "yes" | "no";
  proposedOutcome: "none" | "yes" | "no";
  proposer: string | null;
  proposerSide: "none" | "yes" | "no";
  proposedAt: number;
  disputedAt: number;
  proofUrl: string;
  winningSide: "none" | "yes" | "no";
  settledAt: number;
  feeCollected: bigint;
  payoutPool: bigint;
  totalPaidOut: bigint;
  losersEarnHlo: boolean;
  positions: BetPositionView[];
  raw?: BetAccountData;
}

function sideStr(code: number): "none" | "yes" | "no" {
  if (code === SIDE_YES) return "yes";
  if (code === SIDE_NO) return "no";
  return "none";
}

export function accountToBetView(bet: BetAccountData, positions: readonly BetPositionData[]): BetView {
  const status = betStatusLabel(bet.status);
  return {
    betId: bet.betId,
    pubkey: bet.pubkey,
    escrowVault: bet.escrowVault,
    creator: bet.creator,
    format: bet.format === FORMAT_DUEL_1V1 ? "duel" : "group",
    mode: bet.mode === MODE_PHOENIX_PRICE ? "price" : "referee",
    status,
    statusCode: bet.status,
    title: bet.title,
    marketSymbol: bet.marketSymbol,
    targetPrice1e6: bet.targetPrice1e6,
    comparator: bet.comparator === COMP_GTE ? "gte" : "lt",
    settledPrice1e6: bet.settledPrice1e6,
    settledPriceTs: Number(bet.settledPriceTs),
    duelStake: bet.duelStake,
    lockTime: Number(bet.lockTime),
    expiryTime: Number(bet.expiryTime),
    forfeitWindowSecs: Number(bet.forfeitWindowSecs),
    refereeTimeoutSecs: Number(bet.refereeTimeoutSecs),
    referees: bet.referees.slice(0, bet.refereeCount),
    refereeVotes: bet.refereeVotes.slice(0, bet.refereeCount).map(sideStr),
    yesTotal: bet.yesTotal,
    noTotal: bet.noTotal,
    totalPot: bet.yesTotal + bet.noTotal,
    yesCount: bet.yesCount,
    noCount: bet.noCount,
    duelCounterparty: bet.duelCounterparty === ZERO_ADDRESS ? null : bet.duelCounterparty,
    creatorSide: bet.creatorSide === SIDE_YES ? "yes" : "no",
    proposedOutcome: sideStr(bet.proposedOutcome),
    proposer: bet.proposer === ZERO_ADDRESS ? null : bet.proposer,
    proposerSide: sideStr(bet.proposerSide),
    proposedAt: Number(bet.proposedAt),
    disputedAt: Number(bet.disputedAt),
    proofUrl: bet.proofUrl,
    winningSide: sideStr(bet.winningSide),
    settledAt: Number(bet.settledAt),
    feeCollected: bet.feeCollected,
    payoutPool: bet.payoutPool,
    totalPaidOut: bet.totalPaidOut,
    losersEarnHlo: status === "settled",
    positions: positions.map((p) => ({
      user: p.user,
      side: p.side === SIDE_YES ? "yes" : "no",
      amount: p.amount,
      claimed: p.claimed,
    })),
    raw: bet,
  };
}

function r2JsonToBetView(raw: Record<string, unknown>): BetView {
  const statusMap: Record<string, number> = { open: 0, locked: 1, proposed: 2, disputed: 3, settled: 4, refunded: 5 };
  const status = (raw.status as BetStatusLabel) ?? "open";
  const yesTotal = BigInt(String(raw.yesTotal ?? "0"));
  const noTotal = BigInt(String(raw.noTotal ?? "0"));
  const rawPositions = Array.isArray(raw.positions) ? (raw.positions as Record<string, unknown>[]) : [];
  return {
    betId: BigInt(String(raw.betId ?? "0")),
    pubkey: String(raw.pubkey ?? ""),
    escrowVault: String(raw.escrowVault ?? ""),
    creator: String(raw.creator ?? ""),
    format: raw.format === "group" ? "group" : "duel",
    mode: raw.mode === "referee" ? "referee" : "price",
    status,
    statusCode: statusMap[status] ?? 0,
    title: String(raw.title ?? ""),
    marketSymbol: String(raw.marketSymbol ?? ""),
    targetPrice1e6: BigInt(String(raw.targetPrice1e6 ?? "0")),
    comparator: raw.comparator === "lt" ? "lt" : "gte",
    settledPrice1e6: BigInt(String(raw.settledPrice1e6 ?? "0")),
    settledPriceTs: Number(raw.settledPriceTs ?? 0),
    duelStake: BigInt(String(raw.duelStake ?? "0")),
    lockTime: Number(raw.lockTime ?? 0),
    expiryTime: Number(raw.expiryTime ?? 0),
    forfeitWindowSecs: Number(raw.forfeitWindowSecs ?? 0),
    refereeTimeoutSecs: Number(raw.refereeTimeoutSecs ?? 0),
    referees: Array.isArray(raw.referees) ? (raw.referees as string[]) : [],
    refereeVotes: Array.isArray(raw.refereeVotes) ? (raw.refereeVotes as ("none" | "yes" | "no")[]) : [],
    yesTotal,
    noTotal,
    totalPot: yesTotal + noTotal,
    yesCount: Number(raw.yesCount ?? 0),
    noCount: Number(raw.noCount ?? 0),
    duelCounterparty: typeof raw.duelCounterparty === "string" ? raw.duelCounterparty : null,
    creatorSide: raw.creatorSide === "no" ? "no" : "yes",
    proposedOutcome: (raw.proposedOutcome as "none" | "yes" | "no") ?? "none",
    proposer: typeof raw.proposer === "string" ? raw.proposer : null,
    proposerSide: "none",
    proposedAt: Number(raw.proposedAt ?? 0),
    disputedAt: Number(raw.disputedAt ?? 0),
    proofUrl: String(raw.proofUrl ?? ""),
    winningSide: (raw.winningSide as "none" | "yes" | "no") ?? "none",
    settledAt: Number(raw.settledAt ?? 0),
    feeCollected: BigInt(String(raw.feeCollected ?? "0")),
    payoutPool: BigInt(String(raw.payoutPool ?? "0")),
    totalPaidOut: BigInt(String(raw.totalPaidOut ?? "0")),
    losersEarnHlo: status === "settled",
    positions: rawPositions.map((p) => ({
      user: String(p.user ?? ""),
      side: p.side === "no" ? "no" : "yes",
      amount: BigInt(String(p.amount ?? "0")),
      claimed: Boolean(p.claimed),
    })),
  };
}

export function betShareUrl(appOrigin: string, betId: bigint | string): string {
  return `${appOrigin.replace(/\/$/, "")}/predict/${betId.toString()}`;
}

export function fmtUsdChip(microUsdc: bigint): string {
  const whole = microUsdc / 1_000_000n;
  const cents = Number((microUsdc % 1_000_000n) / 10_000n);
  return cents === 0 ? `$${whole.toString()}` : `$${whole.toString()}.${String(cents).padStart(2, "0")}`;
}

export function fmtTimeLeft(targetSec: number, nowSec: number): string {
  const diff = targetSec - nowSec;
  if (diff <= 0) return "Ended";
  const d = Math.floor(diff / 86_400);
  const h = Math.floor((diff % 86_400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m ${s}s left`;
  return `${s}s left`;
}

export function useBetsFeed() {
  const cfg = useConfig();
  const [bets, setBets] = useState<BetView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const base = cfg.rewardsBase.endsWith("/") ? cfg.rewardsBase : `${cfg.rewardsBase}/`;
      const [r2Res, rpcRes] = await Promise.all([
        fetch(`${base}bets/index.json`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetchAllBetsRpc(cfg.solanaRpc, cfg.betsProgramId).catch(() => null),
      ]);

      const merged = new Map<string, BetView>();
      if (r2Res && Array.isArray((r2Res as { bets?: unknown[] }).bets)) {
        for (const item of (r2Res as { bets: Record<string, unknown>[] }).bets) {
          const v = r2JsonToBetView(item);
          merged.set(v.betId.toString(), v);
        }
      }
      // Prefer live on-chain RPC accounts so freshly created or joined bets show up instantly!
      if (rpcRes) {
        for (const b of rpcRes.bets) {
          const v = accountToBetView(b, rpcRes.positionsByBet.get(b.betId) ?? []);
          merged.set(v.betId.toString(), v);
        }
      }

      const list = [...merged.values()].sort((a, b) => Number(b.betId - a.betId));
      setBets(list);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load bets right now.");
    } finally {
      setLoading(false);
    }
  }, [cfg.rewardsBase, cfg.solanaRpc, cfg.betsProgramId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  return { bets, loading, error, reload: load };
}

export function useBetDetail(betId: bigint | null) {
  const cfg = useConfig();
  const [bet, setBet] = useState<BetView | null>(null);
  const [betsConfig, setBetsConfig] = useState<BetsConfigData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (betId === null) {
      setBet(null);
      setLoading(false);
      return;
    }
    try {
      const base = cfg.rewardsBase.endsWith("/") ? cfg.rewardsBase : `${cfg.rewardsBase}/`;
      const [onChainBet, onChainPositions, onChainCfg, r2Bet] = await Promise.all([
        fetchBetByIdRpc(cfg.solanaRpc, cfg.betsProgramId, betId).catch(() => null),
        fetchBetPositionsRpc(cfg.solanaRpc, cfg.betsProgramId, betId).catch(() => []),
        fetchBetsConfig(cfg.solanaRpc, cfg.betsProgramId).catch(() => null),
        fetch(`${base}bets/${betId.toString()}.json`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      if (onChainCfg) setBetsConfig(onChainCfg);

      if (onChainBet) {
        setBet(accountToBetView(onChainBet, onChainPositions));
        setError(null);
      } else if (r2Bet && typeof r2Bet === "object") {
        setBet(r2JsonToBetView(r2Bet as Record<string, unknown>));
        setError(null);
      } else {
        setBet(null);
        setError("We couldn't find that bet.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load bet details.");
    } finally {
      setLoading(false);
    }
  }, [betId, cfg.rewardsBase, cfg.solanaRpc, cfg.betsProgramId]);

  useEffect(() => {
    setLoading(true);
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);

  return { bet, betsConfig, loading, error, reload: load };
}

export function usePlayDollars(user: string | null) {
  const cfg = useConfig();
  const [balance, setBalance] = useState<bigint>(0n);
  const [loading, setLoading] = useState(false);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetMsg, setFaucetMsg] = useState<{ kind: "ok" | "err"; text: string; sig?: string } | null>(null);

  const reload = useCallback(async () => {
    if (!user) {
      setBalance(0n);
      return;
    }
    setLoading(true);
    try {
      const bal = await fetchUserUsdcBalance(cfg.solanaRpc, user, cfg.usdcMint);
      setBalance(bal);
    } catch {
      // keep previous balance
    } finally {
      setLoading(false);
    }
  }, [cfg.solanaRpc, cfg.usdcMint, user]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const claimFreeDollars = useCallback(async (): Promise<boolean> => {
    if (!user) {
      setFaucetMsg({ kind: "err", text: "Connect your wallet first to receive $1,000 play dollars." });
      return false;
    }
    setFaucetBusy(true);
    setFaucetMsg(null);
    try {
      const rpc = createSolanaRpc(cfg.solanaRpc);
      let blockhashPayload: { blockhash?: string; lastValidBlockHeight?: string } = {};
      try {
        const bh = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
        blockhashPayload = { blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight.toString() };
      } catch {
        // Worker will fetch its own blockhash
      }
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: user, ...blockhashPayload }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        amount?: number;
        signature?: string;
        broadcast?: boolean;
        transaction?: string;
        error?: string;
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.error || "Could not send play dollars right now.");
      }
      if (!body.broadcast && body.transaction) {
        const sig = await rpc
          .sendTransaction(body.transaction as never, { encoding: "base64", preflightCommitment: "confirmed" })
          .send();
        await confirmSignature(rpc, String(sig), body.transaction);
      } else if (body.signature) {
        await confirmSignature(rpc, body.signature);
      }
      await reload();
      setFaucetMsg({
        kind: "ok",
        text: `Added $${body.amount ?? 1000} play dollars to your wallet!`,
        sig: body.signature,
      });
      return true;
    } catch (e) {
      setFaucetMsg({
        kind: "err",
        text: e instanceof Error ? e.message : "Could not send play dollars right now.",
      });
      return false;
    } finally {
      setFaucetBusy(false);
    }
  }, [cfg.solanaRpc, user, reload]);

  return { balance, loading, reload, faucetBusy, faucetMsg, claimFreeDollars };
}
