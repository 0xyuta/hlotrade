use anchor_lang::prelude::*;

#[event]
pub struct BetsInitializedEvent {
    pub authority: Pubkey,
    pub settler: Pubkey,
    pub fee_recipient: Pubkey,
    pub usdc_mint: Pubkey,
    pub min_stake_usdc: u64,
}

#[event]
pub struct BetCreatedEvent {
    pub bet_id: u64,
    pub creator: Pubkey,
    pub format: u8,
    pub mode: u8,
    pub creator_side: u8,
    pub stake: u64,
    pub lock_time: i64,
    pub expiry_time: i64,
}

#[event]
pub struct BetJoinedEvent {
    pub bet_id: u64,
    pub user: Pubkey,
    pub side: u8,
    pub amount: u64,
    pub yes_total: u64,
    pub no_total: u64,
    pub status: u8,
}

#[event]
pub struct OutcomeProposedEvent {
    pub bet_id: u64,
    pub proposer: Pubkey,
    pub proposed_outcome: u8,
    pub proposed_at: i64,
}

#[event]
pub struct OutcomeDisputedEvent {
    pub bet_id: u64,
    pub disputer: Pubkey,
    pub disputed_at: i64,
}

#[event]
pub struct RefereeVotedEvent {
    pub bet_id: u64,
    pub referee: Pubkey,
    pub outcome: u8,
}

#[event]
pub struct BetSettledEvent {
    pub bet_id: u64,
    pub winning_side: u8,
    pub yes_total: u64,
    pub no_total: u64,
    pub fee_collected: u64,
    pub payout_pool: u64,
    pub settled_price_1e6: u64,
    pub settled_at: i64,
}

#[event]
pub struct BetRefundedEvent {
    pub bet_id: u64,
    pub yes_total: u64,
    pub no_total: u64,
    pub fee_collected: u64,
    pub payout_pool: u64,
    pub refunded_at: i64,
}

#[event]
pub struct PayoutClaimedEvent {
    pub bet_id: u64,
    pub recipient: Pubkey,
    pub amount: u64,
    pub is_refund: bool,
}
