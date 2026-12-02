use anchor_lang::prelude::*;

#[error_code]
pub enum HloError {
    #[msg("Unauthorized caller")]
    Unauthorized,
    #[msg("Invalid program data account")]
    InvalidProgramData,
    #[msg("Protocol is paused")]
    IsPaused,
    #[msg("Invalid launch timestamp")]
    InvalidLaunchTime,
    #[msg("Invalid epoch configuration parameters")]
    InvalidEpochParams,
    #[msg("Zero pubkey not allowed")]
    ZeroPubkey,
    #[msg("Zero amount not allowed")]
    ZeroAmount,
    #[msg("Epoch must start at 0 and increment by exactly 1")]
    InvalidEpochSequence,
    #[msg("Epoch has not completed yet")]
    EpochNotOver,
    #[msg("Reference slot must be monotonic")]
    SlotRegressed,
    #[msg("Merkle root cannot be zero")]
    ZeroRoot,
    #[msg("Total entitled cannot decrease")]
    EntitlementDecreased,
    #[msg("Total entitled exceeds Model A epoch emission cap plus refining")]
    OverSchedule,
    #[msg("No epoch checkpoint has been settled yet")]
    NotSettled,
    #[msg("Invalid Merkle proof")]
    InvalidProof,
    #[msg("Nothing new to claim")]
    NothingToClaim,
    #[msg("Total claimed exceeds settled entitlement bound")]
    OverEntitled,
    #[msg("Minting would exceed the 5,000,000 HLO supply cap")]
    SupplyCapExceeded,
    #[msg("Insufficient staked balance")]
    InsufficientStake,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
