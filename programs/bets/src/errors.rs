use anchor_lang::prelude::*;

#[error_code]
pub enum BetsError {
    #[msg("Unauthorized caller")]
    Unauthorized,
    #[msg("Invalid program data account")]
    InvalidProgramData,
    #[msg("Bets protocol is paused")]
    IsPaused,
    #[msg("Zero pubkey not allowed")]
    ZeroPubkey,
    #[msg("Invalid bet parameters")]
    InvalidParams,
    #[msg("Stake is below minimum")]
    StakeTooSmall,
    #[msg("Invalid side (must be YES=1 or NO=2)")]
    InvalidSide,
    #[msg("Bet is not open for joining")]
    BetNotOpen,
    #[msg("Bet lock deadline has passed")]
    LockTimePassed,
    #[msg("Referee wallet is strictly forbidden from betting on this bet")]
    RefereeCannotBet,
    #[msg("Invalid referee configuration (must be 1 or 3 unique non-zero wallets excluding creator)")]
    InvalidReferees,
    #[msg("Duel counterparty must take the opposite side with the exact stake")]
    InvalidDuelMatch,
    #[msg("Creator cannot accept their own 1v1 duel")]
    SelfDuelForbidden,
    #[msg("Bet has not reached expiry time yet")]
    NotExpiredYet,
    #[msg("Both YES and NO sides must have stake to settle")]
    OneSidedBet,
    #[msg("Invalid bet state for this action")]
    InvalidState,
    #[msg("Invalid resolution mode for this instruction")]
    WrongResolutionMode,
    #[msg("Mark price timestamp must be at or after expiry and not in the future")]
    InvalidPriceTimestamp,
    #[msg("Instant confirm is restricted to 2-party bets; multi-party pots use dispute window or referee")]
    InstantAgreeOnlyTwoParty,
    #[msg("Must be on the opposite side to confirm outcome")]
    MustBeOppositeSide,
    #[msg("Proposer cannot dispute their own proposal")]
    ProposerCannotDispute,
    #[msg("Silence forfeit window has not elapsed yet")]
    ForfeitWindowNotOver,
    #[msg("Referee has already voted on this bet")]
    AlreadyVoted,
    #[msg("Refund conditions have not been met")]
    RefundNotEligible,
    #[msg("Position is not eligible for payout")]
    NotEligibleForPayout,
    #[msg("Payout already claimed")]
    AlreadyClaimed,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
