export const DAY = 86_400;
export const MINUTE = 60;

/** HLO SPL token uses 9 decimals so 5,000,000 HLO = 5e15 fits cleanly inside u64. */
export const HLO_DECIMALS = 9;
export const HLO = 10n ** 9n;
export const TRADER_PER_MINUTE = HLO; // 1.0 HLO to that minute's traders
export const VAULT_PER_MINUTE = HLO / 10n; // 0.1 HLO into the vault
export const EMISSION_PER_MINUTE = TRADER_PER_MINUTE + VAULT_PER_MINUTE; // 1.1 HLO
export const MAX_SUPPLY = 5_000_000n * HLO; // 5,000,000 HLO hard cap
export const POOL_RESERVE = 10_000n * HLO; // 10,000 HLO initial pool seed

/** Flight builder fees settle in USDC atomic units (1e-6 USDC). */
export const FEE_DECIMALS = 6;
export const FEE_UNIT = 10n ** 6n;

const FEE_RE = /^(\d+)(?:\.(\d{1,6}))?$/;

/** Decimal USDC string ("0.005969") -> units of 1e-6 USDC (5969n). */
export function parseFeeUnits(s: string): bigint {
  const m = FEE_RE.exec(s);
  if (!m) throw new Error(`bad fee amount "${s}"`);
  return BigInt(m[1]) * FEE_UNIT + BigInt((m[2] ?? "").padEnd(FEE_DECIMALS, "0"));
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
