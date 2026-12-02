use anchor_lang::prelude::*;

#[event]
pub struct InitializedEvent {
    pub authority: Pubkey,
    pub poster: Pubkey,
    pub treasury: Pubkey,
    pub hlo_mint: Pubkey,
    pub launch_time: i64,
    pub pool_reserve: u64,
}

#[event]
pub struct CheckpointSettledEvent {
    pub through_minute: u64,
    pub ref_slot: u64,
    pub root: [u8; 32],
    pub total_entitled: u64,
}

#[event]
pub struct ClaimedEvent {
    pub user: Pubkey,
    pub through_minute: u64,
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
