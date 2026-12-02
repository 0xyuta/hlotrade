use anchor_lang::prelude::*;

pub const BETS_CONFIG_SEED: &[u8] = b"bets_config";
pub const BET_SEED: &[u8] = b"bet";
pub const BET_VAULT_SEED: &[u8] = b"bet_vault";
pub const POSITION_SEED: &[u8] = b"pos";

pub const MIN_STAKE_FLOOR_MICRO_USDC: u64 = 1_000_000; // $1.00 minimum stake floor
pub const SETTLE_FEE_BPS: u64 = 200; // 2% settled bet fee
pub const REFUND_FEE_BPS: u64 = 100; // 1% refund fee (0 HLO rewards)
pub const BPS_DENOM: u64 = 10_000;

pub const MIN_WINDOW_SECS: i64 = 60;
pub const MAX_FORFEIT_WINDOW_SECS: i64 = 7 * 86_400;
pub const MAX_REFEREE_TIMEOUT_SECS: i64 = 14 * 86_400;
pub const MAX_FUTURE_PRICE_SKEW_SECS: i64 = 30;

pub const FORMAT_DUEL_1V1: u8 = 0;
pub const FORMAT_GROUP_POT: u8 = 1;

pub const MODE_PHOENIX_PRICE: u8 = 0;
pub const MODE_CUSTOM_REFEREE: u8 = 1;

pub const COMP_GTE: u8 = 0; // mark >= target -> YES
pub const COMP_LT: u8 = 1; // mark < target -> YES

pub const SIDE_NONE: u8 = 0;
pub const SIDE_YES: u8 = 1;
pub const SIDE_NO: u8 = 2;

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_LOCKED: u8 = 1;
pub const STATUS_PROPOSED: u8 = 2;
pub const STATUS_DISPUTED: u8 = 3;
pub const STATUS_SETTLED: u8 = 4;
pub const STATUS_REFUNDED: u8 = 5;

pub const MAX_TITLE_LEN: usize = 96;
pub const MAX_SYMBOL_LEN: usize = 16;
pub const MAX_PROOF_LEN: usize = 128;

#[account]
#[derive(InitSpace)]
pub struct BetsConfig {
    pub authority: Pubkey,
    pub settler: Pubkey,
    pub fee_recipient: Pubkey,
    pub usdc_mint: Pubkey,
    pub next_bet_id: u64,
    pub min_stake_usdc: u64,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Bet {
    pub bet_id: u64,
    pub creator: Pubkey,
    pub format: u8,
    pub mode: u8,
    pub status: u8,
    pub escrow_vault: Pubkey,
    #[max_len(96)]
    pub title: String,
    #[max_len(16)]
    pub market_symbol: String,
    pub target_price_1e6: u64,
    pub comparator: u8,
    pub settled_price_1e6: u64,
    pub settled_price_ts: i64,
    pub duel_stake: u64,
    pub lock_time: i64,
    pub expiry_time: i64,
    pub forfeit_window_secs: i64,
    pub referee_timeout_secs: i64,
    pub referees: [Pubkey; 3],
    pub referee_count: u8,
    pub referee_votes: [u8; 3],
    pub yes_total: u64,
    pub no_total: u64,
    pub yes_count: u32,
    pub no_count: u32,
    pub duel_counterparty: Pubkey,
    pub creator_side: u8,
    pub proposed_outcome: u8,
    pub proposer: Pubkey,
    pub proposer_side: u8,
    pub proposed_at: i64,
    pub disputed_at: i64,
    #[max_len(128)]
    pub proof_url: String,
    pub winning_side: u8,
    pub settled_at: i64,
    pub fee_collected: u64,
    pub payout_pool: u64,
    pub total_paid_out: u64,
    pub claimed_winning_stake: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Bet {
    pub fn is_referee(&self, key: &Pubkey) -> bool {
        self.referee_index(key).is_some()
    }

    pub fn referee_index(&self, key: &Pubkey) -> Option<usize> {
        let count = (self.referee_count as usize).min(3);
        (0..count).find(|&i| &self.referees[i] == key)
    }

    pub fn total_pot(&self) -> Result<u64> {
        self.yes_total
            .checked_add(self.no_total)
            .ok_or_else(|| error!(crate::errors::BetsError::MathOverflow))
    }
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub bet_id: u64,
    pub user: Pubkey,
    pub side: u8,
    pub amount: u64,
    pub claimed: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateBetParams {
    pub format: u8,
    pub mode: u8,
    pub creator_side: u8,
    pub stake: u64,
    pub title: String,
    pub market_symbol: String,
    pub target_price_1e6: u64,
    pub comparator: u8,
    pub lock_time: i64,
    pub expiry_time: i64,
    pub forfeit_window_secs: i64,
    pub referee_timeout_secs: i64,
    pub referees: [Pubkey; 3],
    pub referee_count: u8,
}

/// Computes exact fee and payout_pool for settlement (2%) or refund (1%).
pub fn split_fee(total_pot: u64, fee_bps: u64) -> Result<(u64, u64)> {
    let fee = u64::try_from((total_pot as u128) * (fee_bps as u128) / (BPS_DENOM as u128))
        .map_err(|_| error!(crate::errors::BetsError::MathOverflow))?;
    let pool = total_pot
        .checked_sub(fee)
        .ok_or_else(|| error!(crate::errors::BetsError::MathOverflow))?;
    Ok((fee, pool))
}

/// Computes exact pro-rata payout for a claimer, sweeping sub-cent rounding dust on the last claimer
/// so the escrow vault drains cleanly to 0 without ever overdrawing `payout_pool`.
pub fn compute_payout(
    stake: u64,
    total_eligible_stake: u64,
    payout_pool: u64,
    total_paid_out: u64,
    claimed_stake_before: u64,
) -> Result<(u64, u64)> {
    let claimed_after = claimed_stake_before
        .checked_add(stake)
        .ok_or_else(|| error!(crate::errors::BetsError::MathOverflow))?;
    let remaining_pool = payout_pool
        .checked_sub(total_paid_out)
        .ok_or_else(|| error!(crate::errors::BetsError::MathOverflow))?;
    let payout = if claimed_after >= total_eligible_stake {
        remaining_pool
    } else {
        let share = u64::try_from(
            (stake as u128)
                .checked_mul(payout_pool as u128)
                .ok_or_else(|| error!(crate::errors::BetsError::MathOverflow))?
                / (total_eligible_stake as u128),
        )
        .map_err(|_| error!(crate::errors::BetsError::MathOverflow))?;
        share.min(remaining_pool)
    };
    Ok((payout, claimed_after))
}
