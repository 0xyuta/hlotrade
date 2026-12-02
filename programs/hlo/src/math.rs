use crate::errors::HloError;
use crate::state::{ACC_PRECISION, DRIP_SECONDS, HLO_UNIT, MAX_SUPPLY, POOL_RESERVE};
use anchor_lang::prelude::*;

/// Model A Smooth per-epoch loser + vault emission cap:
///   eff_p       = max(epoch_price_micro_usdc, p_min_micro_usdc)
///   e_bound     = min(e_max, floor(0.50 * epoch_fees_micro_usdc * 10^9 / eff_p))
///   vault_bound = floor(e_bound / 10)
///   mint_bound  = e_bound + vault_bound   (strictly 0 on 0-fee epochs; <= 68.75 HLO at e_max=62.5)
pub fn model_a_epoch_bounds(
    epoch_fees_micro_usdc: u64,
    epoch_price_micro_usdc: u64,
    e_max: u64,
    p_min_micro_usdc: u64,
) -> Result<(u64, u64, u64)> {
    require!(p_min_micro_usdc > 0, HloError::InvalidEpochParams);
    if epoch_fees_micro_usdc == 0 {
        return Ok((0, 0, 0));
    }
    let eff_p = epoch_price_micro_usdc.max(p_min_micro_usdc) as u128;
    // Exact floor(0.50 * F * 10^9 / eff_p) = (F * 10^9) / (2 * eff_p)
    let numerator = (epoch_fees_micro_usdc as u128)
        .checked_mul(HLO_UNIT as u128)
        .ok_or(HloError::MathOverflow)?;
    let denom = eff_p.checked_mul(2).ok_or(HloError::MathOverflow)?;
    let fee_scaled = numerator / denom;
    let e_bound = u64::try_from(fee_scaled.min(e_max as u128))
        .map_err(|_| error!(HloError::MathOverflow))?;
    let vault_bound = e_bound / 10;
    let mint_bound = e_bound
        .checked_add(vault_bound)
        .ok_or(HloError::MathOverflow)?;
    Ok((e_bound, vault_bound, mint_bound))
}

/// Advances cumulative emission headroom by `mint_bound`, strictly capped by supply room:
///   room = MAX_SUPPLY - POOL_RESERVE + total_burned
pub fn next_cumulative_emission_cap(
    prev_cap: u64,
    mint_bound: u64,
    total_burned: u64,
) -> Result<u64> {
    let room = ((MAX_SUPPLY - POOL_RESERVE) as u128)
        .checked_add(total_burned as u128)
        .ok_or(HloError::MathOverflow)?;
    let added = (prev_cap as u128)
        .checked_add(mint_bound as u128)
        .ok_or(HloError::MathOverflow)?;
    u64::try_from(added.min(room)).map_err(|_| error!(HloError::MathOverflow))
}

/// Claim split: 90% minted to user, 10% retained as refining. Exact: paid + refined == gross.
pub fn split_claim_90_10(gross: u64) -> (u64, u64) {
    let paid = ((gross as u128) * 9 / 10) as u64;
    let refined = gross - paid;
    (paid, refined)
}

/// Buyback split: 90% burned, 10% dripped to stakers. Exact: burned + to_stakers == total.
pub fn split_buyback_90_10(total: u64) -> (u64, u64) {
    let to_stakers = total / 10;
    let burned = total - to_stakers;
    (burned, to_stakers)
}

/// Tail-drip release since `last_drip_ts`.
/// Guardrail: returns 0 when `total_staked == 0` so undripped rewards never divide by zero
/// or leak before the first staker enters.
pub fn releasable_rewards(
    total_staked: u64,
    undripped_rewards: u64,
    last_drip_ts: i64,
    now: i64,
) -> u64 {
    if total_staked == 0 || undripped_rewards == 0 || now <= last_drip_ts {
        return 0;
    }
    let dt = (now - last_drip_ts).min(DRIP_SECONDS) as u128;
    ((undripped_rewards as u128) * dt / (DRIP_SECONDS as u128)) as u64
}

/// Advances tail-drip state in place. Always updates `last_drip_ts = now` (if `now > last_drip_ts`)
/// so the first staker entering after an empty period cannot capture rewards retroactively.
pub fn apply_drip(
    total_staked: u64,
    undripped_rewards: &mut u64,
    acc_per_share: &mut u128,
    last_drip_ts: &mut i64,
    now: i64,
) -> Result<u64> {
    let release = releasable_rewards(total_staked, *undripped_rewards, *last_drip_ts, now);
    if release > 0 {
        *undripped_rewards = undripped_rewards
            .checked_sub(release)
            .ok_or(HloError::MathOverflow)?;
        let delta_acc = (release as u128)
            .checked_mul(ACC_PRECISION)
            .ok_or(HloError::MathOverflow)?
            / (total_staked as u128);
        *acc_per_share = acc_per_share
            .checked_add(delta_acc)
            .ok_or(HloError::MathOverflow)?;
    }
    if now > *last_drip_ts {
        *last_drip_ts = now;
    }
    Ok(release)
}

/// Exact floor(staked * acc / ACC_PRECISION) split into whole + fractional parts to prevent u128 overflow.
pub fn scaled_reward(staked: u64, acc_per_share: u128) -> Result<u64> {
    let s = staked as u128;
    let whole = s
        .checked_mul(acc_per_share / ACC_PRECISION)
        .ok_or(HloError::MathOverflow)?;
    let frac = s
        .checked_mul(acc_per_share % ACC_PRECISION)
        .ok_or(HloError::MathOverflow)?
        / ACC_PRECISION;
    let total = whole.checked_add(frac).ok_or(HloError::MathOverflow)?;
    u64::try_from(total).map_err(|_| error!(HloError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{DEFAULT_P_MIN_MICRO_USDC, MAX_EPOCH_EMISSION};

    #[test]
    fn model_a_smooth_bounds_p_min_floor_and_zero_fee_epoch() {
        // 0-fee quiet epoch emits strictly 0
        let (e0, v0, m0) =
            model_a_epoch_bounds(0, DEFAULT_P_MIN_MICRO_USDC, MAX_EPOCH_EMISSION, DEFAULT_P_MIN_MICRO_USDC).unwrap();
        assert_eq!((e0, v0, m0), (0, 0, 0));

        // $1.00 fees at $0.05 price -> 0.50 * 1.00 / 0.05 = 10.0 HLO losers + 1.0 HLO vault = 11.0 HLO
        let (e1, v1, m1) =
            model_a_epoch_bounds(1_000_000, 50_000, MAX_EPOCH_EMISSION, DEFAULT_P_MIN_MICRO_USDC).unwrap();
        assert_eq!(e1, 10 * HLO_UNIT);
        assert_eq!(v1, 1 * HLO_UNIT);
        assert_eq!(m1, 11 * HLO_UNIT);

        // Flash-dump price $0.001 is clamped to P_min ($0.05)
        let (e_dump, v_dump, m_dump) =
            model_a_epoch_bounds(1_000_000, 1_000, MAX_EPOCH_EMISSION, DEFAULT_P_MIN_MICRO_USDC).unwrap();
        assert_eq!((e_dump, v_dump, m_dump), (e1, v1, m1));

        // High-volume epoch ($100 fees at $0.05 -> 1000 HLO unclamped) caps strictly at 62.5 HLO + 6.25 vault = 68.75 HLO
        let (e_cap, v_cap, m_cap) =
            model_a_epoch_bounds(100_000_000, 50_000, MAX_EPOCH_EMISSION, DEFAULT_P_MIN_MICRO_USDC).unwrap();
        assert_eq!(e_cap, 62_500_000_000);
        assert_eq!(v_cap, 6_250_000_000);
        assert_eq!(m_cap, 68_750_000_000);
    }

    #[test]
    fn zero_stakers_never_leaks_or_divides_by_zero() {
        let mut undripped = 500 * HLO_UNIT;
        let mut acc = 0u128;
        let mut last = 1_000i64;

        let r1 = apply_drip(0, &mut undripped, &mut acc, &mut last, 1_000 + 10 * DRIP_SECONDS).unwrap();
        assert_eq!(r1, 0);
        assert_eq!(undripped, 500 * HLO_UNIT);
        assert_eq!(acc, 0);
        assert_eq!(last, 1_000 + 10 * DRIP_SECONDS);

        let t1 = last;
        let r2 = apply_drip(100 * HLO_UNIT, &mut undripped, &mut acc, &mut last, t1).unwrap();
        assert_eq!(r2, 0);

        let t2 = last + DRIP_SECONDS / 2;
        let r3 = apply_drip(100 * HLO_UNIT, &mut undripped, &mut acc, &mut last, t2).unwrap();
        assert_eq!(r3, 250 * HLO_UNIT);
        assert_eq!(undripped, 250 * HLO_UNIT);
        assert_eq!(scaled_reward(100 * HLO_UNIT, acc).unwrap(), 250 * HLO_UNIT);
    }

    #[test]
    fn supply_cap_refining_and_burn_invariant_never_drifts() {
        let mut mint_supply: u64 = POOL_RESERVE;
        let mut total_burned: u64 = 0;
        let mut total_refined: u64 = 0;
        let initial_room = MAX_SUPPLY - POOL_RESERVE;
        let cap1 = next_cumulative_emission_cap(0, initial_room, total_burned).unwrap();
        assert_eq!(cap1, initial_room);

        let user_a_entitled: u64 = cap1 / 2;
        let mut user_b_entitled: u64 = cap1 - user_a_entitled;
        let (paid_a, ref_a) = split_claim_90_10(user_a_entitled);
        mint_supply += paid_a;
        total_refined += ref_a;
        assert!(mint_supply <= MAX_SUPPLY);

        user_b_entitled += ref_a;
        assert!(user_a_entitled + user_b_entitled <= cap1 + total_refined);

        let (paid_b, ref_b) = split_claim_90_10(user_b_entitled);
        mint_supply += paid_b;
        total_refined += ref_b;
        assert_eq!(mint_supply + ref_b, MAX_SUPPLY);

        let (burned, _to_stakers) = split_buyback_90_10(100_000 * HLO_UNIT);
        mint_supply -= burned;
        total_burned += burned;

        let cap2 = next_cumulative_emission_cap(cap1, burned, total_burned).unwrap();
        assert_eq!(cap2 - cap1, burned);

        let (paid_c, ref_c) = split_claim_90_10(burned + ref_b);
        mint_supply += paid_c;
        total_refined += ref_c;
        assert!(total_refined >= ref_a + ref_b + ref_c);
        assert_eq!(mint_supply + ref_c, MAX_SUPPLY);
        assert!(mint_supply <= MAX_SUPPLY);
    }
}
