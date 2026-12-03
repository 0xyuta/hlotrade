export const DAY = 86_400;
export const MINUTE = 60;
export const DEFAULT_EPOCH_SECONDS = 3_600; // 1h production epoch
export const DEVNET_EPOCH_SECONDS = 300; // 5m Devnet demo epoch
export const MIN_EPOCH_SECONDS = 60;

/** HLO SPL token uses 9 decimals so 5,000,000 HLO = 5e15 fits cleanly inside u64. */
export const HLO_DECIMALS = 9;
export const HLO = 10n ** 9n;
export const MAX_SUPPLY = 5_000_000n * HLO; // 5,000,000 HLO hard SPL cap
export const POOL_RESERVE = 10_000n * HLO; // 10,000 HLO initial pool seed

/** Model A Smooth ceiling: 62.5 HLO / epoch (= 1,500 HLO / day at 1h epochs). */
export const MAX_EPOCH_EMISSION = 62_500_000_000n;
/** Model A Smooth vault ceiling per epoch: floor(62.5 / 10) = 6.25 HLO / epoch. */
export const MAX_EPOCH_VAULT_ADD = MAX_EPOCH_EMISSION / 10n;
/** Default P_min floor: $0.05 in micro-USDC (matches 10,000 HLO + 500 USDC seed). */
export const DEFAULT_P_MIN_MICRO_USDC = 50_000n;

/**
 * Legacy minute-mode constants retained temporarily until Day 3 updates the frontend UI.
 * @deprecated Use MAX_EPOCH_EMISSION / modelAEpochBounds.
 */
export const TRADER_PER_MINUTE = HLO;
export const VAULT_PER_MINUTE = HLO / 10n;
export const EMISSION_PER_MINUTE = TRADER_PER_MINUTE + VAULT_PER_MINUTE;

/** Bet fees & prices use 6-decimal USDC atomic units (1e-6 USDC). */
export const FEE_DECIMALS = 6;
export const FEE_UNIT = 10n ** 6n;

/** Fixed-point precision multiplier for per-bet loser weights w_{u,i} = f_i * (s_u / L_i). */
export const WEIGHT_SCALE = 10n ** 9n;

const FEE_RE = /^(\d+)(?:\.(\d{1,6}))?$/;

/** Decimal USDC string ("0.005969") -> units of 1e-6 USDC (5969n). */
export function parseFeeUnits(s: string): bigint {
  const m = FEE_RE.exec(s);
  if (!m) throw new Error(`bad fee amount "${s}"`);
  return BigInt(m[1]) * FEE_UNIT + BigInt((m[2] ?? "").padEnd(FEE_DECIMALS, "0"));
}

export interface ModelAEpochBounds {
  effectivePriceMicroUsdc: bigint;
  eBound: bigint;
  vaultBound: bigint;
  mintBound: bigint;
}

/**
 * Model A Smooth exact integer bounds matching `programs/hlo/src/math.rs::model_a_epoch_bounds` 1:1:
 *   eff_p       = max(epoch_price_micro_usdc, p_min_micro_usdc)
 *   e_bound     = min(e_max, floor(0.50 * F * 10^9 / eff_p))
 *   vault_bound = floor(e_bound / 10)
 *   mint_bound  = e_bound + vault_bound   (strictly 0 when F == 0)
 */
export function modelAEpochBounds(
  epochFeesMicroUsdc: bigint,
  epochPriceMicroUsdc: bigint,
  eMax: bigint = MAX_EPOCH_EMISSION,
  pMinMicroUsdc: bigint = DEFAULT_P_MIN_MICRO_USDC,
): ModelAEpochBounds {
  if (epochFeesMicroUsdc < 0n) throw new Error(`negative epochFeesMicroUsdc ${epochFeesMicroUsdc}`);
  if (epochPriceMicroUsdc < 0n) throw new Error(`negative epochPriceMicroUsdc ${epochPriceMicroUsdc}`);
  if (eMax <= 0n || eMax > MAX_EPOCH_EMISSION) throw new Error(`invalid eMax ${eMax}`);
  if (pMinMicroUsdc <= 0n) throw new Error(`invalid pMinMicroUsdc ${pMinMicroUsdc}`);

  const effectivePriceMicroUsdc = epochPriceMicroUsdc > pMinMicroUsdc ? epochPriceMicroUsdc : pMinMicroUsdc;
  if (epochFeesMicroUsdc === 0n) {
    return { effectivePriceMicroUsdc, eBound: 0n, vaultBound: 0n, mintBound: 0n };
  }

  // Exact floor(0.50 * F * 10^9 / eff_p) = (F * 10^9) / (2 * eff_p)
  const feeScaled = (epochFeesMicroUsdc * HLO) / (2n * effectivePriceMicroUsdc);
  const eBound = feeScaled < eMax ? feeScaled : eMax;
  const vaultBound = eBound / 10n;
  return {
    effectivePriceMicroUsdc,
    eBound,
    vaultBound,
    mintBound: eBound + vaultBound,
  };
}

/**
 * Advances cumulative emission headroom by `mintBound`, strictly capped by supply room:
 *   room = MAX_SUPPLY - POOL_RESERVE + totalBurned
 * Matches `programs/hlo/src/math.rs::next_cumulative_emission_cap` 1:1.
 */
export function nextCumulativeEmissionCap(
  prevCap: bigint,
  mintBound: bigint,
  totalBurned: bigint,
): bigint {
  if (prevCap < 0n || mintBound < 0n || totalBurned < 0n) {
    throw new Error("negative argument to nextCumulativeEmissionCap");
  }
  const room = MAX_SUPPLY - POOL_RESERVE + totalBurned;
  const added = prevCap + mintBound;
  return added < room ? added : room;
}

/** Claim split matching programs/hlo/src/math.rs 1:1 (exact: paid + refined == gross). */
export function splitClaim90_10(gross: bigint): { paid: bigint; refined: bigint } {
  if (gross < 0n) throw new Error(`negative gross ${gross}`);
  const paid = (gross * 9n) / 10n;
  return { paid, refined: gross - paid };
}

/** Buyback split matching programs/hlo/src/math.rs 1:1 (exact: burned + toStakers == total). */
export function splitBuyback90_10(total: bigint): { burned: bigint; toStakers: bigint } {
  if (total < 0n) throw new Error(`negative buyback ${total}`);
  const toStakers = total / 10n;
  return { burned: total - toStakers, toStakers };
}

export const dayOf = (t: number): number => Math.floor(t / DAY);
export const minuteOf = (launchTime: number, blockTimeSec: number): number =>
  Math.floor((blockTimeSec - launchTime) / MINUTE);
export const epochOf = (launchTime: number, epochSeconds: number, blockTimeSec: number): number =>
  Math.floor((blockTimeSec - launchTime) / epochSeconds);
