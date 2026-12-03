import { decodePubkey, isValidPubkey, type Addr } from "./address.js";
import { WEIGHT_SCALE } from "./units.js";

export type BetSide = "yes" | "no";

export interface BetPositionInput {
  user: Addr;
  side: BetSide;
  /** Deposited USDC stake in atomic micro-USDC (1e-6 USDC), > 0. */
  stake: bigint;
}

export interface BetSettlementInput {
  betId: bigint;
  epoch: number;
  /** Only "settled" bets contribute loser weight & epoch fees; "refunded" bets earn strictly 0. */
  outcome: "settled" | "refunded";
  /** Fee collected in micro-USDC (2% on settled bets; ignored on refunded bets). */
  feeCollected: bigint;
  /** Required when outcome === "settled". */
  winningSide?: BetSide;
  /** All wallet positions in this bet (calc strictly filters to losers only). */
  positions: readonly BetPositionInput[];
}

export interface LoserWeightRow {
  epoch: number;
  user: Addr;
  /** Scaled loser weight sum_i floor(f_i * WEIGHT_SCALE * s_u / L_i). */
  weight: bigint;
}

export interface EpochLoserWeights {
  epoch: number;
  /** Total settled bet fees F in micro-USDC (strictly excludes refunded bets). */
  totalFeesMicroUsdc: bigint;
  /** Sum of all scaled loser weights across all settled bets in this epoch. */
  totalWeight: bigint;
  /** Per-loser scaled weight W_u = sum_i w_{u,i}. Winners and refunded users are strictly absent. */
  byUser: Map<Addr, bigint>;
  /** Per-loser display fee-weight in micro-USDC (floor(W_u / WEIGHT_SCALE)). */
  loserFeesMicroUsdcByUser: Map<Addr, bigint>;
  /** Sorted canonical rows for CSV archival & verification. */
  rows: LoserWeightRow[];
  settledBetCount: number;
  refundedBetCount: number;
}

export const EPOCH_TABLE_HEADER = "epoch,user,weight";
const EPOCH_ROW_RE = /^(0|[1-9]\d*),([1-9A-HJ-NP-Za-km-z]{32,44}),([1-9]\d*)$/;

const cmpRow = (a: LoserWeightRow, b: LoserWeightRow) =>
  a.epoch - b.epoch || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0);

export function epochTableCsv(rows: readonly LoserWeightRow[]): string {
  return [EPOCH_TABLE_HEADER, ...rows.map((r) => `${r.epoch},${r.user},${r.weight}`)].join("\n");
}

export function parseEpochTableCsv(text: string): LoserWeightRow[] {
  const lines = text.split("\n");
  if (lines[0] !== EPOCH_TABLE_HEADER) throw new Error("bad epoch table header");
  const rows: LoserWeightRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const m = EPOCH_ROW_RE.exec(lines[i]);
    if (!m || !isValidPubkey(m[2])) throw new Error(`bad epoch table line ${i + 1}`);
    const row: LoserWeightRow = { epoch: Number(m[1]), user: m[2] as Addr, weight: BigInt(m[3]) };
    if (rows.length > 0 && cmpRow(rows[rows.length - 1], row) >= 0) {
      throw new Error(`epoch table out of order at line ${i + 1}`);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Computes exact Losers-Only per-bet weights for a single epoch:
 *   w_{u,i} = floor(f_i * WEIGHT_SCALE * s_u / L_i)
 * Rules strictly enforced:
 * - Refunded bets (1% refund fee) contribute strictly 0 fees, 0 loser weight, 0 HLO, and 0 vault points.
 * - Winning-side positions in settled bets earn strictly 0 weight, 0 HLO, and 0 vault points.
 * - Duplicate bet IDs in the same input are rejected to prevent double-counting.
 */
export function computeEpochLoserWeights(
  bets: readonly BetSettlementInput[],
  epoch: number,
): EpochLoserWeights {
  if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Error(`invalid epoch ${epoch}`);

  const seenBetIds = new Set<bigint>();
  const byUser = new Map<Addr, bigint>();
  let totalFeesMicroUsdc = 0n;
  let totalWeight = 0n;
  let settledBetCount = 0;
  let refundedBetCount = 0;

  for (const bet of bets) {
    if (bet.epoch !== epoch) {
      throw new Error(`bet ${bet.betId} belongs to epoch ${bet.epoch}, expected ${epoch}`);
    }
    if (seenBetIds.has(bet.betId)) {
      throw new Error(`duplicate betId ${bet.betId} in epoch ${epoch}`);
    }
    seenBetIds.add(bet.betId);

    // Refunded bets NEVER generate loser rewards, epoch fees, or vault points
    if (bet.outcome === "refunded") {
      refundedBetCount++;
      continue;
    }

    if (bet.winningSide !== "yes" && bet.winningSide !== "no") {
      throw new Error(`settled bet ${bet.betId} missing valid winningSide`);
    }
    if (bet.feeCollected <= 0n) {
      throw new Error(`settled bet ${bet.betId} has non-positive feeCollected ${bet.feeCollected}`);
    }

    const losingSide: BetSide = bet.winningSide === "yes" ? "no" : "yes";
    const seenUsers = new Set<Addr>();
    const losers: BetPositionInput[] = [];
    let totalLosingStake = 0n;

    for (const pos of bet.positions) {
      decodePubkey(pos.user);
      if (pos.stake <= 0n) throw new Error(`bet ${bet.betId} has non-positive stake for ${pos.user}`);
      if (seenUsers.has(pos.user)) throw new Error(`bet ${bet.betId} has duplicate wallet ${pos.user}`);
      seenUsers.add(pos.user);

      if (pos.side === losingSide) {
        losers.push(pos);
        totalLosingStake += pos.stake;
      }
    }

    if (losers.length === 0 || totalLosingStake <= 0n) {
      throw new Error(`settled bet ${bet.betId} has no losing positions`);
    }

    settledBetCount++;
    totalFeesMicroUsdc += bet.feeCollected;

    // Exact scaled weight per loser: w_{u,i} = floor(f_i * WEIGHT_SCALE * s_u / L_i)
    for (const loser of losers) {
      const w = (bet.feeCollected * WEIGHT_SCALE * loser.stake) / totalLosingStake;
      if (w > 0n) {
        byUser.set(loser.user, (byUser.get(loser.user) ?? 0n) + w);
        totalWeight += w;
      }
    }
  }

  const rows: LoserWeightRow[] = [...byUser.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([user, weight]) => ({ epoch, user, weight }));

  const loserFeesMicroUsdcByUser = new Map<Addr, bigint>();
  for (const row of rows) {
    loserFeesMicroUsdcByUser.set(row.user, row.weight / WEIGHT_SCALE);
  }

  return {
    epoch,
    totalFeesMicroUsdc,
    totalWeight,
    byUser,
    loserFeesMicroUsdcByUser,
    rows,
    settledBetCount,
    refundedBetCount,
  };
}
