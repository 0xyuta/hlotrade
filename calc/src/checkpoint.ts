import type { Addr } from "./address.js";
import { computeEpochLoserWeights, type BetSettlementInput, type LoserWeightRow } from "./bets.js";
import { minimumAt, popsAt, type EpochSeed, type PopMinimum } from "./pop.js";
import {
  DEFAULT_EPOCH_SECONDS,
  DEFAULT_P_MIN_MICRO_USDC,
  MAX_EPOCH_EMISSION,
  MAX_SUPPLY,
  MIN_EPOCH_SECONDS,
  modelAEpochBounds,
  nextCumulativeEmissionCap,
  POOL_RESERVE,
  WEIGHT_SCALE,
} from "./units.js";

/** Display breakdown per user (not in the Merkle leaf). Invariant: mined + fromVault + refined == earned. */
export interface UserTotals {
  /** Cumulative loser fee-weight in micro-USDC (approximate display value; exact weight is scaled by WEIGHT_SCALE). */
  fees: bigint;
  mined: bigint;
  fromVault: bigint;
  refined: bigint;
}

export interface EpochCalcState {
  epochLaunchTime: number;
  epochSeconds: number;
  eMax: bigint;
  pMinMicroUsdc: bigint;
  odds: number;
  nextEpoch: number; // strictly 0, 1, 2, ...
  refSlot: bigint;
  emitted: bigint; // cumulative newly emitted HLO (losers + vault)
  cumulativeEmissionCap: bigint; // matches GlobalConfig.cumulative_emission_cap
  vault: bigint; // HLO currently sitting in the rolling vault
  points: Map<Addr, bigint>; // scaled loser points since last pop (WEIGHT_SCALE * micro-USDC)
  pointsTotal: bigint;
  earned: Map<Addr, bigint>; // cumulative entitlement E(u)
  totals: Map<Addr, UserTotals>;
  refiningCarry: bigint;
}

export interface EpochCheckpointInput {
  epoch: number;
  refSlot: bigint;
  /** Settled and/or refunded bets closing in `epoch` (refunded bets earn strictly 0). */
  bets: readonly BetSettlementInput[];
  /** Epoch median HLO price in micro-USDC (clamped >= pMinMicroUsdc). */
  epochPriceMicroUsdc: bigint;
  /**
   * Required ONLY on active epochs (settled bet fees > 0).
   * Quiet 0-fee epochs skip seed resolution completely, emit 0 HLO, and never roll the vault.
   */
  seed?: EpochSeed;
  /** On-chain GlobalConfig.total_burned at refSlot. */
  burned: bigint;
  /** Delta GlobalConfig.total_refined since previous checkpoint. */
  refined: bigint;
  /** On-chain UserClaim.claimed map at refSlot. */
  claimed: ReadonlyMap<Addr, bigint>;
  minimum: PopMinimum;
}

export interface EpochVaultPop {
  epoch: number;
  slot: bigint;
  amount: bigint;
  kept: bigint;
  recipients: number;
  pointsTotal: bigint;
}

export interface EpochCheckpointResult {
  epoch: number;
  refSlot: bigint;
  /** Total settled bet fees F in micro-USDC (strictly excludes refunded bets). */
  epochFeesMicroUsdc: bigint;
  /** Effective HLO price max(epochPriceMicroUsdc, pMinMicroUsdc). */
  effectivePriceMicroUsdc: bigint;
  eBound: bigint;
  vaultBound: bigint;
  mintBound: bigint;
  cumulativeEmissionCap: bigint;
  emitted: bigint;
  toLosers: bigint;
  toVault: bigint;
  roundingDustToVault: bigint;
  settledBetCount: number;
  refundedBetCount: number;
  rows: LoserWeightRow[];
  pop: EpochVaultPop | null;
  refiningPool: bigint;
  refiningShared: bigint;
  refiningCarry: bigint;
  vault: bigint;
  points: Map<Addr, bigint>;
  pointsTotal: bigint;
  sharePoints: bigint;
  totalEntitled: bigint;
  entitlements: Map<Addr, bigint>;
  totals: Map<Addr, UserTotals>;
}

const HASH_RE = /^0x[0-9a-f]{64}$/;

const checkOdds = (odds: unknown): number => {
  if (typeof odds !== "number" || !Number.isSafeInteger(odds) || odds < 1) {
    throw new Error(`pop odds ${odds} is not a positive integer`);
  }
  return odds;
};

export function newEpochCalcState(args: {
  epochLaunchTime: number;
  epochSeconds?: number;
  eMax?: bigint;
  pMinMicroUsdc?: bigint;
  odds: number;
}): EpochCalcState {
  const epochSeconds = args.epochSeconds ?? DEFAULT_EPOCH_SECONDS;
  const eMax = args.eMax ?? MAX_EPOCH_EMISSION;
  const pMinMicroUsdc = args.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC;
  if (!Number.isSafeInteger(args.epochLaunchTime) || args.epochLaunchTime <= 0) {
    throw new Error(`invalid epochLaunchTime ${args.epochLaunchTime}`);
  }
  if (!Number.isSafeInteger(epochSeconds) || epochSeconds < MIN_EPOCH_SECONDS) {
    throw new Error(`invalid epochSeconds ${epochSeconds}`);
  }
  if (eMax <= 0n || eMax > MAX_EPOCH_EMISSION) throw new Error(`invalid eMax ${eMax}`);
  if (pMinMicroUsdc <= 0n) throw new Error(`invalid pMinMicroUsdc ${pMinMicroUsdc}`);

  return {
    epochLaunchTime: args.epochLaunchTime,
    epochSeconds,
    eMax,
    pMinMicroUsdc,
    odds: checkOdds(args.odds),
    nextEpoch: 0,
    refSlot: 0n,
    emitted: 0n,
    cumulativeEmissionCap: 0n,
    vault: 0n,
    points: new Map(),
    pointsTotal: 0n,
    earned: new Map(),
    totals: new Map(),
    refiningCarry: 0n,
  };
}

const add = (m: Map<Addr, bigint>, u: Addr, v: bigint) => m.set(u, (m.get(u) ?? 0n) + v);
const tot = (s: EpochCalcState, u: Addr): UserTotals => {
  let t = s.totals.get(u);
  if (!t) s.totals.set(u, (t = { fees: 0n, mined: 0n, fromVault: 0n, refined: 0n }));
  return t;
};
const minBig = (a: bigint, b: bigint) => (a < b ? a : b);

const pointsAtLeast = (points: ReadonlyMap<Addr, bigint>, least: bigint): bigint => {
  let sum = 0n;
  for (const p of points.values()) if (p >= least) sum += p;
  return sum;
};

/** 90% of the vault shared by points among wallets with at least `least`; 10% + dust stays; all points reset. */
function popVault(s: EpochCalcState, epoch: number, slot: bigint, least: bigint): EpochVaultPop {
  const v = s.vault;
  const pay = (v * 9n) / 10n;
  let amount = 0n;
  let recipients = 0;
  const shared = pointsAtLeast(s.points, least);
  if (shared > 0n) {
    for (const [u, p] of s.points) {
      if (p < least) continue;
      const a = (pay * p) / shared;
      if (a > 0n) {
        add(s.earned, u, a);
        tot(s, u).fromVault += a;
        amount += a;
        recipients++;
      }
    }
  }
  const out: EpochVaultPop = { epoch, slot, amount, kept: v - amount, recipients, pointsTotal: shared };
  s.vault = v - amount;
  s.points = new Map();
  s.pointsTotal = 0n;
  return out;
}

/**
 * Settles strictly ONE completed epoch (`input.epoch === s.nextEpoch`) under Model A Smooth:
 * - Quiet 0-fee epochs emit 0 HLO, skip seed lookup, and never roll the vault.
 * - Active epochs compute Model A Smooth bounds, distribute `eAvail` strictly to bet losers by
 *   `w_{u,i} = f_i * (s_u / L_i)`, roll sub-lamport rounding dust straight into the vault so
 *   `sum(paid) + toVault === eAvail + vaultAvail` holds to the exact atomic unit, and roll the
 *   1-in-odds Solana blockhash vault pop.
 * - Finally distributes refining (`refined + carry`) proportionally to unclaimed balances.
 */
export function applyEpochCheckpoint(
  s: EpochCalcState,
  input: EpochCheckpointInput,
): EpochCheckpointResult {
  if (!Number.isSafeInteger(input.epoch) || input.epoch < 0) {
    throw new Error(`epoch ${input.epoch} is not a non-negative safe integer`);
  }
  if (input.epoch !== s.nextEpoch) {
    throw new Error(`strict 1-epoch settlement violated: got epoch ${input.epoch}, expected ${s.nextEpoch}`);
  }
  if (input.refSlot < s.refSlot) {
    throw new Error(`refSlot ${input.refSlot} regressed below ${s.refSlot}`);
  }
  if (input.burned < 0n) throw new Error(`burned ${input.burned} is negative`);
  if (input.refined < 0n) throw new Error(`refined ${input.refined} is negative`);

  const weights = computeEpochLoserWeights(input.bets, input.epoch);
  const F = weights.totalFeesMicroUsdc;
  const bounds = modelAEpochBounds(F, input.epochPriceMicroUsdc, s.eMax, s.pMinMicroUsdc);
  const nextCap = nextCumulativeEmissionCap(s.cumulativeEmissionCap, bounds.mintBound, input.burned);

  let emitted = 0n;
  let toLosers = 0n;
  let toVault = 0n;
  let roundingDustToVault = 0n;
  let pop: EpochVaultPop | null = null;

  if (F > 0n) {
    if (!input.seed) {
      throw new Error(`active epoch ${input.epoch} (fees=${F}) requires a Solana blockhash seed`);
    }
    if (input.seed.epoch !== input.epoch) {
      throw new Error(`seed epoch ${input.seed.epoch} does not match epoch ${input.epoch}`);
    }
    if (!HASH_RE.test(input.seed.hash)) {
      throw new Error(`seed for epoch ${input.epoch}: bad block hash ${input.seed.hash}`);
    }
    if (input.seed.slot < 0n) {
      throw new Error(`seed for epoch ${input.epoch}: negative slot ${input.seed.slot}`);
    }

    const room = MAX_SUPPLY - POOL_RESERVE + input.burned;
    const left = room > s.emitted ? room - s.emitted : 0n;
    const eAvail = minBig(bounds.eBound, left);
    const vAvail = minBig(bounds.vaultBound, left - eAvail);
    emitted = eAvail + vAvail;
    s.emitted += emitted;

    let paid = 0n;
    if (weights.totalWeight > 0n) {
      for (const row of weights.rows) {
        const share = (eAvail * row.weight) / weights.totalWeight;
        const t = tot(s, row.user);
        t.fees += row.weight / WEIGHT_SCALE;
        if (share > 0n) {
          add(s.earned, row.user, share);
          t.mined += share;
          paid += share;
        }
        add(s.points, row.user, row.weight);
      }
      s.pointsTotal += weights.totalWeight;
    }

    roundingDustToVault = eAvail - paid;
    toLosers = paid;
    toVault = vAvail + roundingDustToVault;
    s.vault += toVault;

    // Exact atomic-unit conservation check: sum(paid) + toVault === eAvail + vAvail === emitted
    if (toLosers + toVault !== emitted) {
      throw new Error(`internal accounting mismatch in epoch ${input.epoch}`);
    }

    if (popsAt(input.seed.hash, input.epoch, s.odds)) {
      pop = popVault(s, input.epoch, input.seed.slot, minimumAt(input.minimum, input.epoch));
    }
  }

  s.cumulativeEmissionCap = nextCap;
  s.nextEpoch = input.epoch + 1;
  s.refSlot = input.refSlot;

  // Refining: pool plus carry, distributed proportionally by unclaimed balance at refSlot.
  const refiningPool = input.refined + s.refiningCarry;
  let refiningShared = 0n;
  if (refiningPool > 0n) {
    const base: [Addr, bigint][] = [];
    let totalUnclaimed = 0n;
    for (const [u, e] of s.earned) {
      const cl = input.claimed.get(u) ?? 0n;
      if (e > cl) {
        base.push([u, e - cl]);
        totalUnclaimed += e - cl;
      }
    }
    if (totalUnclaimed > 0n) {
      for (const [u, b] of base) {
        const a = (refiningPool * b) / totalUnclaimed;
        if (a > 0n) {
          add(s.earned, u, a);
          tot(s, u).refined += a;
          refiningShared += a;
        }
      }
    }
  }
  s.refiningCarry = refiningPool - refiningShared;

  let totalEntitled = 0n;
  const entitlements = new Map<Addr, bigint>();
  for (const [u, e] of s.earned) {
    if (e > 0n) entitlements.set(u, e);
    totalEntitled += e;
  }

  return {
    epoch: input.epoch,
    refSlot: input.refSlot,
    epochFeesMicroUsdc: F,
    effectivePriceMicroUsdc: bounds.effectivePriceMicroUsdc,
    eBound: bounds.eBound,
    vaultBound: bounds.vaultBound,
    mintBound: bounds.mintBound,
    cumulativeEmissionCap: nextCap,
    emitted,
    toLosers,
    toVault,
    roundingDustToVault,
    settledBetCount: weights.settledBetCount,
    refundedBetCount: weights.refundedBetCount,
    rows: weights.rows,
    pop,
    refiningPool,
    refiningShared,
    refiningCarry: s.refiningCarry,
    vault: s.vault,
    points: new Map(s.points),
    pointsTotal: s.pointsTotal,
    sharePoints: pointsAtLeast(s.points, minimumAt(input.minimum, s.nextEpoch)),
    totalEntitled,
    entitlements,
    totals: new Map([...s.totals].map(([u, t]) => [u, { ...t }] as const)),
  };
}

const byAddr = ([a]: [Addr, unknown], [b]: [Addr, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

/** Deterministic JSON state snapshot. Version 4: Model A Smooth Epoch Losers-Only engine. */
export function serializeEpochState(s: EpochCalcState): string {
  const m = (x: Map<Addr, bigint>) => [...x].sort(byAddr).map(([u, v]) => [u, v.toString()]);
  const t = [...s.totals]
    .sort(byAddr)
    .map(([u, v]) => [u, v.fees.toString(), v.mined.toString(), v.fromVault.toString(), v.refined.toString()]);
  return JSON.stringify({
    v: 4,
    epochLaunchTime: s.epochLaunchTime,
    epochSeconds: s.epochSeconds,
    eMax: s.eMax.toString(),
    pMinMicroUsdc: s.pMinMicroUsdc.toString(),
    odds: s.odds,
    nextEpoch: s.nextEpoch,
    refSlot: s.refSlot.toString(),
    emitted: s.emitted.toString(),
    cumulativeEmissionCap: s.cumulativeEmissionCap.toString(),
    vault: s.vault.toString(),
    points: m(s.points),
    pointsTotal: s.pointsTotal.toString(),
    earned: m(s.earned),
    totals: t,
    refiningCarry: s.refiningCarry.toString(),
  });
}

export function deserializeEpochState(text: string): EpochCalcState {
  const j = JSON.parse(text);
  if (j.v !== 4) throw new Error(`unsupported calc state version ${j.v} (expected 4 for Model A Smooth)`);
  if (!Number.isSafeInteger(j.epochLaunchTime)) throw new Error(`bad epochLaunchTime ${j.epochLaunchTime}`);
  if (!Number.isSafeInteger(j.epochSeconds) || j.epochSeconds < MIN_EPOCH_SECONDS) {
    throw new Error(`bad epochSeconds ${j.epochSeconds}`);
  }
  const odds = checkOdds(j.odds);
  const m = (a: [string, string][]) => new Map(a.map(([u, v]) => [u as Addr, BigInt(v)] as const));
  return {
    epochLaunchTime: j.epochLaunchTime,
    epochSeconds: j.epochSeconds,
    eMax: BigInt(j.eMax),
    pMinMicroUsdc: BigInt(j.pMinMicroUsdc),
    odds,
    nextEpoch: j.nextEpoch,
    refSlot: BigInt(j.refSlot),
    emitted: BigInt(j.emitted),
    cumulativeEmissionCap: BigInt(j.cumulativeEmissionCap),
    vault: BigInt(j.vault),
    points: m(j.points),
    pointsTotal: BigInt(j.pointsTotal),
    earned: m(j.earned),
    totals: new Map(
      (j.totals as string[][]).map(
        ([u, f, mi, fv, r]) => [u as Addr, { fees: BigInt(f), mined: BigInt(mi), fromVault: BigInt(fv), refined: BigInt(r) }] as const,
      ),
    ),
    refiningCarry: BigInt(j.refiningCarry),
  };
}
