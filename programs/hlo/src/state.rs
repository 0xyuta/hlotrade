use anchor_lang::prelude::*;

pub const HLO_DECIMALS: u8 = 9;
pub const HLO_UNIT: u64 = 1_000_000_000; // 10^9
pub const MAX_SUPPLY: u64 = 5_000_000 * HLO_UNIT; // 5,000,000 HLO (5e15, fits cleanly in u64)
pub const POOL_RESERVE: u64 = 10_000 * HLO_UNIT; // 10,000 HLO initial pool seed
pub const TRADER_PER_MINUTE: u64 = HLO_UNIT; // 1.0 HLO
pub const VAULT_PER_MINUTE: u64 = HLO_UNIT / 10; // 0.1 HLO
pub const EMISSION_PER_MINUTE: u64 = TRADER_PER_MINUTE + VAULT_PER_MINUTE; // 1.1 HLO
pub const MINUTE_SECONDS: i64 = 60;
pub const DRIP_SECONDS: i64 = 86_400; // 1 day tail-drip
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
    pub launch_time: i64,
    pub has_settled: bool,
    pub paused: bool,
    pub latest_minute: u64,
    pub latest_slot: u64,
    pub latest_root: [u8; 32],
    pub latest_total_entitled: u64,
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
