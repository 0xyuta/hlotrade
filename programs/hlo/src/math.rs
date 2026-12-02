use crate::errors::HloError;
use crate::state::{ACC_PRECISION, DRIP_SECONDS, EMISSION_PER_MINUTE, MAX_SUPPLY, POOL_RESERVE};
use anchor_lang::prelude::*;

/// Maximum newly emitted HLO allowed through the end of `through_minute`, bounded by supply room.
/// Room = MAX_SUPPLY - POOL_RESERVE + total_burned (matches `@hlo/calc` 1:1).
pub fn emission_allowed_through(through_minute: u64, total_burned: u64) -> Result<u64> {
    let minutes_elapsed = (through_minute as u128)
        .checked_add(1)
        .ok_or(HloError::MathOverflow)?;
    let schedule = minutes_elapsed
        .checked_mul(EMISSION_PER_MINUTE as u128)
        .ok_or(HloError::MathOverflow)?;
    let room = ((MAX_SUPPLY - POOL_RESERVE) as u128)
        .checked_add(total_burned as u128)
        .ok_or(HloError::MathOverflow)?;
    let allowed = schedule.min(room);
    u64::try_from(allowed).map_err(|_| error!(HloError::MathOverflow))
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
    use crate::state::HLO_UNIT;

    #[test]
    fn zero_stakers_never_leaks_or_divides_by_zero() {
        let mut undripped = 500 * HLO_UNIT;
        let mut acc = 0u128;
        let mut last = 1_000i64;

        // 10 days pass with 0 stakers: nothing drips, last_drip_ts advances cleanly.
        let r1 = apply_drip(0, &mut undripped, &mut acc, &mut last, 1_000 + 10 * DRIP_SECONDS).unwrap();
        assert_eq!(r1, 0);
        assert_eq!(undripped, 500 * HLO_UNIT);
        assert_eq!(acc, 0);
        assert_eq!(last, 1_000 + 10 * DRIP_SECONDS);

        // First staker enters at t = last: immediate release at same second is 0 (no JIT capture).
        let t1 = last;
        let r2 = apply_drip(100 * HLO_UNIT, &mut undripped, &mut acc, &mut last, t1).unwrap();
        assert_eq!(r2, 0);
        assert_eq!(undripped, 500 * HLO_UNIT);

        // Half a day later: 50% of undripped releases smoothly to the staker.
        let t2 = last + DRIP_SECONDS / 2;
        let r3 = apply_drip(100 * HLO_UNIT, &mut undripped, &mut acc, &mut last, t2).unwrap();
        assert_eq!(r3, 250 * HLO_UNIT);
        assert_eq!(undripped, 250 * HLO_UNIT);
        assert_eq!(scaled_reward(100 * HLO_UNIT, acc).unwrap(), 250 * HLO_UNIT);
    }

    #[test]
    fn supply_cap_refining_and_burn_invariant_never_drifts() {
        // Simulate filling the entire 5M cap, claiming with 10% refining, redistributing refining,
        // then executing 90% buyback burns and emitting into freed room.
        let mut mint_supply: u64 = POOL_RESERVE;
        let mut total_burned: u64 = 0;
        let mut total_refined: u64 = 0;
        let mut emitted: u64 = 0;

        // Step 1: Emit all initial room (MAX_SUPPLY - POOL_RESERVE)
        let initial_room = MAX_SUPPLY - POOL_RESERVE;
        emitted += initial_room;
        let user_a_entitled: u64 = emitted / 2;
        let mut user_b_entitled: u64 = emitted - user_a_entitled;
        assert_eq!(user_a_entitled + user_b_entitled, initial_room);

        // Step 2: User A claims everything (90% minted, 10% refined)
        let (paid_a, ref_a) = split_claim_90_10(user_a_entitled);
        assert_eq!(paid_a + ref_a, user_a_entitled);
        mint_supply += paid_a;
        total_refined += ref_a;
        assert!(mint_supply <= MAX_SUPPLY);

        // Calc redistributes ref_a to unclaimed User B
        user_b_entitled += ref_a;
        let max_allowed = emission_allowed_through(10_000_000, total_burned).unwrap() + total_refined;
        assert!(user_a_entitled + user_b_entitled <= max_allowed);

        // Step 3: User B claims everything (90% minted, 10% refined)
        let (paid_b, ref_b) = split_claim_90_10(user_b_entitled);
        mint_supply += paid_b;
        total_refined += ref_b;
        // Exact invariant: mint_supply = POOL_RESERVE + emitted - ref_b <= MAX_SUPPLY
        assert_eq!(mint_supply + ref_b, MAX_SUPPLY);
        assert!(mint_supply <= MAX_SUPPLY);

        // Step 4: Buyback of 100,000 HLO -> 90,000 burned, 10,000 to stakers
        let buyback_amt = 100_000 * HLO_UNIT;
        let (burned, to_stakers) = split_buyback_90_10(buyback_amt);
        assert_eq!(burned, 90_000 * HLO_UNIT);
        assert_eq!(to_stakers, 10_000 * HLO_UNIT);
        mint_supply -= burned;
        total_burned += burned;

        // Step 5: Calc room expands by exact `burned`, allowing `burned` more emission
        let new_room = MAX_SUPPLY - POOL_RESERVE + total_burned;
        let extra_emit = new_room - emitted;
        assert_eq!(extra_emit, burned);
        emitted += extra_emit;
        assert_eq!(emitted, new_room);

        // Even if the last holder claims BOTH `extra_emit` + carried `ref_b`, mint_supply stays <= MAX_SUPPLY!
        let gross_c = extra_emit + ref_b;
        let (paid_c, ref_c) = split_claim_90_10(gross_c);
        mint_supply += paid_c;
        total_refined += ref_c;
        assert_eq!(mint_supply + ref_c, MAX_SUPPLY);
        assert!(total_refined > 0);
        assert!(mint_supply <= MAX_SUPPLY);
    }
}
