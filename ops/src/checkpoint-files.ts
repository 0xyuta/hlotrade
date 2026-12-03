import { sha256 } from "@noble/hashes/sha2.js";
import {
  epochOf,
  epochTableCsv,
  SENTINEL,
  type Addr,
  type EpochCheckpointResult,
  type Hash32,
  type RewardsTree,
  type SolanaCluster,
} from "@hlo/calc";
import {
  COMP_GTE,
  FORMAT_DUEL_1V1,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
  STATUS_DISPUTED,
  STATUS_LOCKED,
  STATUS_OPEN,
  STATUS_PROPOSED,
  STATUS_REFUNDED,
  STATUS_SETTLED,
  ZERO_ADDRESS,
  type BetAccountData,
  type PositionAccountData,
} from "./bets-program.js";

export interface EpochArchiveFile {
  v: 3;
  cluster: SolanaCluster;
  hloProgramId: string;
  betsProgramId: string;
  epoch: number;
  epochLaunchTime: number;
  epochSeconds: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  epochFeesMicroUsdc: string;
  effectivePriceMicroUsdc: string;
  eBound: string;
  vaultBound: string;
  cumulativeEmissionCap: string;
  emitted: string;
  toLosers: string;
  toVault: string;
  settledBetCount: number;
  refundedBetCount: number;
  publishedAt: number;
  /** Canonical CSV of loser weights added in this epoch (`epoch,user,weight`). */
  table: string;
}

export interface UserEntry {
  entitlement: string;
  fees: string;
  mined: string;
  fromVault: string;
  refined: string;
  /** Scaled loser points since the last vault pop (WEIGHT_SCALE * micro-USDC). */
  points: string;
}

export interface UserFileEntry extends UserEntry {
  proof: Hash32[];
}

export interface UserFile {
  v: 3;
  cluster: SolanaCluster;
  hloProgramId: string;
  epoch: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  publishedAt: number;
  vault: { amount: string; pointsTotal: string };
  users: Record<string, UserFileEntry>;
}

export interface EpochPopEntry {
  epoch: number;
  slot: string;
  amount: string;
  kept: string;
  recipients: number;
}

export interface LatestFile extends EpochArchiveFile {
  spotPriceMicroUsdc: string;
  totalBurned: string;
  totalRefined: string;
  totalStaked: string;
  vault: { amount: string; pointsTotal: string; odds: number; lastPopEpoch: number };
  pops: EpochPopEntry[];
}

export interface BetPositionView {
  user: string;
  side: "yes" | "no";
  amount: string;
  claimed: boolean;
}

export type BetStatusLabel = "open" | "locked" | "proposed" | "disputed" | "settled" | "refunded";

export interface BetPublicView {
  v: 1;
  cluster: SolanaCluster;
  betsProgramId: string;
  betId: string;
  pubkey: string;
  escrowVault: string;
  creator: string;
  format: "duel" | "group";
  mode: "price" | "referee";
  status: BetStatusLabel;
  title: string;
  marketSymbol: string;
  targetPrice1e6: string;
  comparator: "gte" | "lt";
  settledPrice1e6: string;
  settledPriceTs: number;
  duelStake: string;
  lockTime: number;
  expiryTime: number;
  forfeitWindowSecs: number;
  refereeTimeoutSecs: number;
  referees: string[];
  refereeVotes: ("none" | "yes" | "no")[];
  yesTotal: string;
  noTotal: string;
  totalPot: string;
  yesCount: number;
  noCount: number;
  duelCounterparty: string | null;
  creatorSide: "yes" | "no";
  proposedOutcome: "none" | "yes" | "no";
  proposer: string | null;
  proposedAt: number;
  disputedAt: number;
  proofUrl: string;
  winningSide: "none" | "yes" | "no";
  settledAt: number;
  settledEpoch: number | null;
  feeCollected: string;
  payoutPool: string;
  totalPaidOut: string;
  losersEarnHlo: boolean;
  positions: BetPositionView[];
  updatedAt: number;
}

export interface BetsIndexFile {
  v: 1;
  cluster: SolanaCluster;
  betsProgramId: string;
  hloProgramId: string;
  updatedAt: number;
  count: number;
  bets: Omit<BetPublicView, "v" | "cluster" | "betsProgramId" | "positions">[];
}

export const LATEST_PATH = "latest.json";
export const BETS_INDEX_PATH = "bets/index.json";
export const epochPath = (e: number) => `epochs/${e}.json`;
export const betFilePath = (betId: bigint | string) => `bets/${betId.toString()}.json`;
export const betCardPath = (betId: bigint | string) => `bets/${betId.toString()}.png`;
export const MAX_POPS = 10;

/** Uniform 256-bucket shard (`users/00.json`..`users/ff.json`) derived from sha256(base58 pubkey). */
export function userBucket(user: Addr): string {
  const h = sha256(new TextEncoder().encode(user));
  return h[0].toString(16).padStart(2, "0");
}

export const userFilePath = (user: Addr): string => `users/${userBucket(user)}.json`;

function statusLabel(s: number): BetStatusLabel {
  switch (s) {
    case STATUS_OPEN:
      return "open";
    case STATUS_LOCKED:
      return "locked";
    case STATUS_PROPOSED:
      return "proposed";
    case STATUS_DISPUTED:
      return "disputed";
    case STATUS_SETTLED:
      return "settled";
    case STATUS_REFUNDED:
      return "refunded";
    default:
      return "open";
  }
}

function sideLabel(s: number): "none" | "yes" | "no" {
  if (s === SIDE_YES) return "yes";
  if (s === SIDE_NO) return "no";
  return "none";
}

export function buildBetPublicView(args: {
  cluster: SolanaCluster;
  betsProgramId: string;
  bet: BetAccountData;
  positions: readonly PositionAccountData[];
  epochLaunchTime: number;
  epochSeconds: number;
  updatedAt: number;
}): BetPublicView {
  const { cluster, betsProgramId, bet, positions, epochLaunchTime, epochSeconds, updatedAt } = args;
  const totalPot = bet.yesTotal + bet.noTotal;
  const status = statusLabel(bet.status);
  const settledEpoch =
    bet.settledAt > 0n
      ? Math.max(0, epochOf(epochLaunchTime, epochSeconds, Number(bet.settledAt)))
      : null;

  return {
    v: 1,
    cluster,
    betsProgramId,
    betId: bet.betId.toString(),
    pubkey: bet.pubkey,
    escrowVault: bet.escrowVault,
    creator: bet.creator,
    format: bet.format === FORMAT_DUEL_1V1 ? "duel" : "group",
    mode: bet.mode === MODE_PHOENIX_PRICE ? "price" : "referee",
    status,
    title: bet.title,
    marketSymbol: bet.marketSymbol,
    targetPrice1e6: bet.targetPrice1e6.toString(),
    comparator: bet.comparator === COMP_GTE ? "gte" : "lt",
    settledPrice1e6: bet.settledPrice1e6.toString(),
    settledPriceTs: Number(bet.settledPriceTs),
    duelStake: bet.duelStake.toString(),
    lockTime: Number(bet.lockTime),
    expiryTime: Number(bet.expiryTime),
    forfeitWindowSecs: Number(bet.forfeitWindowSecs),
    refereeTimeoutSecs: Number(bet.refereeTimeoutSecs),
    referees: bet.referees.slice(0, bet.refereeCount),
    refereeVotes: bet.refereeVotes.slice(0, bet.refereeCount).map(sideLabel),
    yesTotal: bet.yesTotal.toString(),
    noTotal: bet.noTotal.toString(),
    totalPot: totalPot.toString(),
    yesCount: bet.yesCount,
    noCount: bet.noCount,
    duelCounterparty: bet.duelCounterparty === ZERO_ADDRESS ? null : bet.duelCounterparty,
    creatorSide: bet.creatorSide === SIDE_YES ? "yes" : "no",
    proposedOutcome: sideLabel(bet.proposedOutcome),
    proposer: bet.proposer === ZERO_ADDRESS ? null : bet.proposer,
    proposedAt: Number(bet.proposedAt),
    disputedAt: Number(bet.disputedAt),
    proofUrl: bet.proofUrl,
    winningSide: sideLabel(bet.winningSide),
    settledAt: Number(bet.settledAt),
    settledEpoch,
    feeCollected: bet.feeCollected.toString(),
    payoutPool: bet.payoutPool.toString(),
    totalPaidOut: bet.totalPaidOut.toString(),
    losersEarnHlo: status === "settled",
    positions: positions.map((p) => ({
      user: p.user,
      side: p.side === SIDE_YES ? "yes" : "no",
      amount: p.amount.toString(),
      claimed: p.claimed,
    })),
    updatedAt,
  };
}

export function buildBetsIndexFile(args: {
  cluster: SolanaCluster;
  betsProgramId: string;
  hloProgramId: string;
  views: readonly BetPublicView[];
  updatedAt: number;
}): BetsIndexFile {
  return {
    v: 1,
    cluster: args.cluster,
    betsProgramId: args.betsProgramId,
    hloProgramId: args.hloProgramId,
    updatedAt: args.updatedAt,
    count: args.views.length,
    bets: [...args.views]
      .sort((a, b) => Number(BigInt(b.betId) - BigInt(a.betId)))
      .map(({ v: _v, cluster: _c, betsProgramId: _b, positions: _p, ...summary }) => summary),
  };
}

export function buildEpochFiles(args: {
  cluster: SolanaCluster;
  hloProgramId: string;
  betsProgramId: string;
  epochLaunchTime: number;
  epochSeconds: number;
  odds: number;
  result: EpochCheckpointResult;
  tree: RewardsTree;
  spotPriceMicroUsdc: bigint;
  totalBurned: bigint;
  totalRefined: bigint;
  totalStaked: bigint;
  priorPops: readonly EpochPopEntry[];
  priorLastPopEpoch: number;
  publishedAt: number;
}): {
  epochFile: EpochArchiveFile;
  latest: LatestFile;
  userFiles: Map<string, UserFile>;
  pops: EpochPopEntry[];
  lastPopEpoch: number;
} {
  const { cluster, hloProgramId, betsProgramId, epochLaunchTime, epochSeconds, odds, result, tree, publishedAt } = args;

  const newPop: EpochPopEntry | null = result.pop
    ? {
        epoch: result.pop.epoch,
        slot: result.pop.slot.toString(),
        amount: result.pop.amount.toString(),
        kept: result.pop.kept.toString(),
        recipients: result.pop.recipients,
      }
    : null;
  const pops = (newPop ? [newPop, ...args.priorPops] : [...args.priorPops]).slice(0, MAX_POPS);
  const lastPopEpoch = newPop ? newPop.epoch : args.priorLastPopEpoch;

  const epochFile: EpochArchiveFile = {
    v: 3,
    cluster,
    hloProgramId,
    betsProgramId,
    epoch: result.epoch,
    epochLaunchTime,
    epochSeconds,
    refSlot: result.refSlot.toString(),
    root: tree.root,
    totalEntitled: result.totalEntitled.toString(),
    epochFeesMicroUsdc: result.epochFeesMicroUsdc.toString(),
    effectivePriceMicroUsdc: result.effectivePriceMicroUsdc.toString(),
    eBound: result.eBound.toString(),
    vaultBound: result.vaultBound.toString(),
    cumulativeEmissionCap: result.cumulativeEmissionCap.toString(),
    emitted: result.emitted.toString(),
    toLosers: result.toLosers.toString(),
    toVault: result.toVault.toString(),
    settledBetCount: result.settledBetCount,
    refundedBetCount: result.refundedBetCount,
    publishedAt,
    table: epochTableCsv(result.rows),
  };

  const latest: LatestFile = {
    ...epochFile,
    spotPriceMicroUsdc: args.spotPriceMicroUsdc.toString(),
    totalBurned: args.totalBurned.toString(),
    totalRefined: args.totalRefined.toString(),
    totalStaked: args.totalStaked.toString(),
    vault: {
      amount: result.vault.toString(),
      pointsTotal: result.pointsTotal.toString(),
      odds,
      lastPopEpoch,
    },
    pops,
  };

  const buckets = new Map<string, Record<string, UserFileEntry>>();
  const allUsers = new Set<Addr>([...result.totals.keys(), ...result.points.keys(), ...result.entitlements.keys()]);
  for (const user of allUsers) {
    if (user === SENTINEL) continue;
    const t = result.totals.get(user) ?? { fees: 0n, mined: 0n, fromVault: 0n, refined: 0n };
    const ent = result.entitlements.get(user) ?? 0n;
    const pts = result.points.get(user) ?? 0n;
    const proof = ent > 0n ? (tree.proofs.get(user)?.proof ?? []) : [];
    const bucket = userBucket(user);
    let rec = buckets.get(bucket);
    if (!rec) buckets.set(bucket, (rec = {}));
    rec[user] = {
      entitlement: ent.toString(),
      fees: t.fees.toString(),
      mined: t.mined.toString(),
      fromVault: t.fromVault.toString(),
      refined: t.refined.toString(),
      points: pts.toString(),
      proof,
    };
  }

  const userFiles = new Map<string, UserFile>();
  for (const [bucket, users] of buckets) {
    userFiles.set(`users/${bucket}.json`, {
      v: 3,
      cluster,
      hloProgramId,
      epoch: result.epoch,
      refSlot: result.refSlot.toString(),
      root: tree.root,
      totalEntitled: result.totalEntitled.toString(),
      publishedAt,
      vault: {
        amount: result.vault.toString(),
        pointsTotal: result.pointsTotal.toString(),
      },
      users,
    });
  }

  return { epochFile, latest, userFiles, pops, lastPopEpoch };
}
