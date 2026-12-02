use anchor_lang::prelude::*;

#[event]
pub struct InitializedEvent {
    pub authority: Pubkey,
    pub poster: Pubkey,
    pub treasury: Pubkey,
    pub hlo_mint: Pubkey,
    pub epoch_launch_time: i64,
    pub epoch_seconds: i64,
    pub e_max: u64,
    pub p_min_micro_usdc: u64,
    pub pool_reserve: u64,
}

#[event]
pub struct EpochCheckpointSettledEvent {
    pub through_epoch: u64,
    pub ref_slot: u64,
    pub root: [u8; 32],
    pub total_entitled: u64,
    pub epoch_fees_micro_usdc: u64,
    pub epoch_price_micro_usdc: u64,
    pub e_bound: u64,
    pub vault_bound: u64,
    pub cumulative_emission_cap: u64,
}

#[event]
pub struct ClaimedEvent {
    pub user: Pubkey,
    pub through_epoch: u64,
    pub claimed_total: u64,
    pub paid: u64,
    pub refined: u64,
}

#[event]
pub struct StakedEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub total_staked: u64,
}

#[event]
pub struct UnstakedEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub total_staked: u64,
}

#[event]
pub struct StakingRewardPaidEvent {
    pub user: Pubkey,
    pub amount: u64,
}

#[event]
pub struct BuybackRecordedEvent {
    pub payer: Pubkey,
    pub total_amount: u64,
    pub burned: u64,
    pub to_stakers: u64,
    pub total_burned: u64,
}

#[event]
pub struct PausedEvent {
    pub paused: bool,
}

#[event]
pub struct PosterUpdatedEvent {
    pub poster: Pubkey,
}
