use anchor_lang::prelude::*;

pub const HLO_DECIMALS: u8 = 9;
pub const HLO_UNIT: u64 = 1_000_000_000; // 10^9
pub const MAX_SUPPLY: u64 = 5_000_000 * HLO_UNIT; // 5,000,000 HLO hard SPL cap
pub const POOL_RESERVE: u64 = 10_000 * HLO_UNIT; // 10,000 HLO initial pool seed
/// Model A Smooth ceiling: 62.5 HLO / epoch (= 1,500 HLO / day at 1h epochs).
pub const MAX_EPOCH_EMISSION: u64 = 62_500_000_000;
/// Default P_min floor: $0.05 in micro-USDC (matches 10,000 HLO + 500 USDC pool seed).
pub const DEFAULT_P_MIN_MICRO_USDC: u64 = 50_000;
pub const MIN_EPOCH_SECONDS: i64 = 60;
pub const DRIP_SECONDS: i64 = 86_400; // 24h tail-drip to stakers
pub const ACC_PRECISION: u128 = 1_000_000_000_000_000_000; // 1e18

pub const CONFIG_SEED: &[u8] = b"config";
pub const MINT_SEED: &[u8] = b"hlo_mint";
pub const STAKE_VAULT_SEED: &[u8] = b"stake_vault";
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";
pub const CLAIM_SEED: &[u8] = b"claim";
pub const STAKE_SEED: &[u8] = b"stake";

#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub authority: Pubkey,
    pub poster: Pubkey,
    pub treasury: Pubkey,
    pub hlo_mint: Pubkey,
    pub stake_vault: Pubkey,
    pub reward_vault: Pubkey,
    pub epoch_launch_time: i64,
    pub epoch_seconds: i64,
    pub e_max: u64,
    pub p_min_micro_usdc: u64,
    pub has_settled: bool,
    pub paused: bool,
    pub latest_epoch: u64,
    pub latest_slot: u64,
    pub latest_root: [u8; 32],
    pub latest_total_entitled: u64,
    pub cumulative_emission_cap: u64,
    pub total_claimed_gross: u64,
    pub total_paid: u64,
    pub total_refined: u64,
    pub total_burned: u64,
    pub total_staked: u64,
    pub acc_per_share: u128,
    pub undripped_rewards: u64,
    pub reward_balance: u64,
    pub last_drip_ts: i64,
    pub bump: u8,
    pub mint_bump: u8,
    pub stake_vault_bump: u8,
    pub reward_vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UserClaim {
    pub user: Pubkey,
    pub claimed: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UserStake {
    pub user: Pubkey,
    pub staked: u64,
    pub debt: u64,
    pub owed: u64,
    pub bump: u8,
}
