use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

pub mod errors;
pub mod events;
pub mod math;
pub mod merkle;
pub mod state;

use errors::HloError;
use events::*;
use math::*;
use merkle::verify_proof;
use state::*;

declare_id!("7bWfaD7FxKHdpoCa3UrQieWufbSnAYo52AZyaoFXU7V6");

#[program]
pub mod hlo {
    use super::*;

    /// Initializes the global HLO epoch state, creates the 9-decimal 5M-cap SPL mint & vaults,
    /// and mints POOL_RESERVE (10,000 HLO) to the treasury ATA for initial Raydium CPMM seeding.
    /// Bound strictly to the program's upgrade authority (`deployer.json`).
    pub fn initialize(
        ctx: Context<Initialize>,
        epoch_launch_time: i64,
        epoch_seconds: i64,
        e_max: u64,
        p_min_micro_usdc: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            epoch_launch_time > 0 && epoch_launch_time <= now,
            HloError::InvalidLaunchTime
        );
        require!(
            epoch_seconds >= MIN_EPOCH_SECONDS
                && e_max > 0
                && e_max <= MAX_EPOCH_EMISSION
                && p_min_micro_usdc > 0,
            HloError::InvalidEpochParams
        );
        require!(ctx.accounts.poster.key() != Pubkey::default(), HloError::ZeroPubkey);
        require!(ctx.accounts.treasury.key() != Pubkey::default(), HloError::ZeroPubkey);

        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.poster = ctx.accounts.poster.key();
        config.treasury = ctx.accounts.treasury.key();
        config.hlo_mint = ctx.accounts.hlo_mint.key();
        config.stake_vault = ctx.accounts.stake_vault.key();
        config.reward_vault = ctx.accounts.reward_vault.key();
        config.epoch_launch_time = epoch_launch_time;
        config.epoch_seconds = epoch_seconds;
        config.e_max = e_max;
        config.p_min_micro_usdc = p_min_micro_usdc;
        config.has_settled = false;
        config.paused = false;
        config.latest_epoch = 0;
        config.latest_slot = 0;
        config.latest_root = [0u8; 32];
        config.latest_total_entitled = 0;
        config.cumulative_emission_cap = 0;
        config.total_claimed_gross = 0;
        config.total_paid = 0;
        config.total_refined = 0;
        config.total_burned = 0;
        config.total_staked = 0;
        config.acc_per_share = 0;
        config.undripped_rewards = 0;
        config.reward_balance = 0;
        config.last_drip_ts = now;
        config.bump = ctx.bumps.config;
        config.mint_bump = ctx.bumps.hlo_mint;
        config.stake_vault_bump = ctx.bumps.stake_vault;
        config.reward_vault_bump = ctx.bumps.reward_vault;

        let config_bump = config.bump;
        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];

        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.hlo_mint.to_account_info(),
                    to: ctx.accounts.treasury_hlo_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer_seeds,
            ),
            POOL_RESERVE,
        )?;

        emit!(InitializedEvent {
            authority: ctx.accounts.authority.key(),
            poster: ctx.accounts.poster.key(),
            treasury: ctx.accounts.treasury.key(),
            hlo_mint: ctx.accounts.hlo_mint.key(),
            epoch_launch_time,
            epoch_seconds,
            e_max,
            p_min_micro_usdc,
            pool_reserve: POOL_RESERVE,
        });

        Ok(())
    }

    /// Settles exactly ONE completed epoch under Model A Smooth bounds:
    /// - First call enforces `through_epoch == 0` (`!has_settled`).
    /// - Subsequent calls strictly enforce `through_epoch == latest_epoch + 1` (preventing quiet + viral batching).
    /// - Enforces `epoch_launch_time + (through_epoch + 1) * epoch_seconds <= now`.
    /// - Enforces `e_bound = min(e_max, floor(0.50 * F * 10^9 / max(P, P_min)))` and `vault_bound = floor(e_bound / 10)`.
    pub fn settle_epoch_checkpoint(
        ctx: Context<SettleEpochCheckpoint>,
        through_epoch: u64,
        ref_slot: u64,
        root: [u8; 32],
        total_entitled: u64,
        epoch_fees_micro_usdc: u64,
        epoch_price_micro_usdc: u64,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(!config.paused, HloError::IsPaused);

        if !config.has_settled {
            require!(through_epoch == 0, HloError::InvalidEpochSequence);
        } else {
            let expected = config
                .latest_epoch
                .checked_add(1)
                .ok_or(HloError::MathOverflow)?;
            require!(through_epoch == expected, HloError::InvalidEpochSequence);
        }

        require!(ref_slot >= config.latest_slot, HloError::SlotRegressed);
        require!(root != [0u8; 32], HloError::ZeroRoot);
        require!(
            total_entitled >= config.latest_total_entitled,
            HloError::EntitlementDecreased
        );

        let now = Clock::get()?.unix_timestamp;
        let epoch_end = config
            .epoch_launch_time
            .checked_add(
                i64::try_from(
                    (through_epoch as u128 + 1)
                        .checked_mul(config.epoch_seconds as u128)
                        .ok_or(HloError::MathOverflow)?,
                )
                .map_err(|_| error!(HloError::MathOverflow))?,
            )
            .ok_or(HloError::MathOverflow)?;
        require!(epoch_end <= now, HloError::EpochNotOver);

        let (e_bound, vault_bound, mint_bound) = model_a_epoch_bounds(
            epoch_fees_micro_usdc,
            epoch_price_micro_usdc,
            config.e_max,
            config.p_min_micro_usdc,
        )?;
        let next_cap = next_cumulative_emission_cap(
            config.cumulative_emission_cap,
            mint_bound,
            config.total_burned,
        )?;
        let max_allowed = next_cap
            .checked_add(config.total_refined)
            .ok_or(HloError::MathOverflow)?;
        require!(total_entitled <= max_allowed, HloError::OverSchedule);

        config.has_settled = true;
        config.latest_epoch = through_epoch;
        config.latest_slot = ref_slot;
        config.latest_root = root;
        config.latest_total_entitled = total_entitled;
        config.cumulative_emission_cap = next_cap;

        emit!(EpochCheckpointSettledEvent {
            through_epoch,
            ref_slot,
            root,
            total_entitled,
            epoch_fees_micro_usdc,
            epoch_price_micro_usdc,
            e_bound,
            vault_bound,
            cumulative_emission_cap: next_cap,
        });

        Ok(())
    }

    /// Claims cumulative loser HLO rewards against the latest settled Merkle root.
    /// Mints 90% to the user's ATA and records 10% refining for remaining unclaimed holders.
    pub fn claim(ctx: Context<Claim>, entitlement: u64, proof: Vec<[u8; 32]>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(!config.paused, HloError::IsPaused);
        require!(config.has_settled, HloError::NotSettled);

        let user_key = ctx.accounts.user.key();
        require!(
            verify_proof(&proof, config.latest_root, &user_key, entitlement),
            HloError::InvalidProof
        );

        let user_claim = &mut ctx.accounts.user_claim;
        if user_claim.user == Pubkey::default() {
            user_claim.user = user_key;
            user_claim.bump = ctx.bumps.user_claim;
        }
        require!(entitlement > user_claim.claimed, HloError::NothingToClaim);

        let gross = entitlement
            .checked_sub(user_claim.claimed)
            .ok_or(HloError::MathOverflow)?;
        let new_total_claimed = config
            .total_claimed_gross
            .checked_add(gross)
            .ok_or(HloError::MathOverflow)?;
        require!(
            new_total_claimed <= config.latest_total_entitled,
            HloError::OverEntitled
        );

        let (paid, refined) = split_claim_90_10(gross);
        let new_supply = ctx
            .accounts
            .hlo_mint
            .supply
            .checked_add(paid)
            .ok_or(HloError::MathOverflow)?;
        require!(new_supply <= MAX_SUPPLY, HloError::SupplyCapExceeded);

        user_claim.claimed = entitlement;
        config.total_claimed_gross = new_total_claimed;
        config.total_paid = config
            .total_paid
            .checked_add(paid)
            .ok_or(HloError::MathOverflow)?;
        config.total_refined = config
            .total_refined
            .checked_add(refined)
            .ok_or(HloError::MathOverflow)?;

        let through_epoch = config.latest_epoch;
        let config_bump = config.bump;

        if paid > 0 {
            let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];
            token::mint_to(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    MintTo {
                        mint: ctx.accounts.hlo_mint.to_account_info(),
                        to: ctx.accounts.user_hlo_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                paid,
            )?;
        }

        emit!(ClaimedEvent {
            user: user_key,
            through_epoch,
            claimed_total: entitlement,
            paid,
            refined,
        });

        Ok(())
    }

    /// Stakes HLO into the stake vault to earn the stakers' 10% share of buyback HLO (no lock).
    pub fn stake(ctx: Context<StakeAction>, amount: u64) -> Result<()> {
        require!(amount > 0, HloError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        let user_stake = &mut ctx.accounts.user_stake;

        if user_stake.user == Pubkey::default() {
            user_stake.user = ctx.accounts.user.key();
            user_stake.bump = ctx.bumps.user_stake;
        }

        drip_config(config, now)?;
        settle_user_stake(user_stake, config.acc_per_share)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_hlo_ata.to_account_info(),
                    to: ctx.accounts.stake_vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;

        user_stake.staked = user_stake
            .staked
            .checked_add(amount)
            .ok_or(HloError::MathOverflow)?;
        config.total_staked = config
            .total_staked
            .checked_add(amount)
            .ok_or(HloError::MathOverflow)?;
        user_stake.debt = scaled_reward(user_stake.staked, config.acc_per_share)?;

        emit!(StakedEvent {
            user: ctx.accounts.user.key(),
            amount,
            total_staked: config.total_staked,
        });

        Ok(())
    }

    /// Unstakes HLO at any time (no lock).
    pub fn unstake(ctx: Context<UnstakeAction>, amount: u64) -> Result<()> {
        require!(amount > 0, HloError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        let user_stake = &mut ctx.accounts.user_stake;
        require!(user_stake.staked >= amount, HloError::InsufficientStake);

        drip_config(config, now)?;
        settle_user_stake(user_stake, config.acc_per_share)?;

        user_stake.staked = user_stake
            .staked
            .checked_sub(amount)
            .ok_or(HloError::MathOverflow)?;
        config.total_staked = config
            .total_staked
            .checked_sub(amount)
            .ok_or(HloError::MathOverflow)?;
        user_stake.debt = scaled_reward(user_stake.staked, config.acc_per_share)?;

        let config_bump = config.bump;
        let total_staked = config.total_staked;
        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.stake_vault.to_account_info(),
                    to: ctx.accounts.user_hlo_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
        )?;

        emit!(UnstakedEvent {
            user: ctx.accounts.user.key(),
            amount,
            total_staked,
        });

        Ok(())
    }

    /// Claims accrued staking rewards from the reward vault, bounded strictly by released rewards.
    pub fn claim_staking_rewards(ctx: Context<ClaimStakingRewards>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        let user_stake = &mut ctx.accounts.user_stake;

        drip_config(config, now)?;
        settle_user_stake(user_stake, config.acc_per_share)?;

        let released = config
            .reward_balance
            .saturating_sub(config.undripped_rewards);
        let pay = user_stake.owed.min(released);
        user_stake.owed = user_stake
            .owed
            .checked_sub(pay)
            .ok_or(HloError::MathOverflow)?;
        config.reward_balance = config
            .reward_balance
            .checked_sub(pay)
            .ok_or(HloError::MathOverflow)?;

        let config_bump = config.bump;
        if pay > 0 {
            let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.reward_vault.to_account_info(),
                        to: ctx.accounts.user_hlo_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                pay,
            )?;
        }

        emit!(StakingRewardPaidEvent {
            user: ctx.accounts.user.key(),
            amount: pay,
        });

        Ok(())
    }

    /// Processes bought-back HLO from Bucket 1 (hourly USDC fee buyback cron):
    /// burns 90% permanently via SPL burn (expanding emission supply room) and transfers 10%
    /// into the staking reward vault as undripped 24h tail-drip rewards.
    pub fn record_buyback(ctx: Context<RecordBuyback>, amount: u64) -> Result<()> {
        require!(amount > 0, HloError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let (burned, to_stakers) = split_buyback_90_10(amount);

        if burned > 0 {
            token::burn(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Burn {
                        mint: ctx.accounts.hlo_mint.to_account_info(),
                        from: ctx.accounts.payer_hlo_ata.to_account_info(),
                        authority: ctx.accounts.payer.to_account_info(),
                    },
                ),
                burned,
            )?;
        }

        if to_stakers > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.payer_hlo_ata.to_account_info(),
                        to: ctx.accounts.reward_vault.to_account_info(),
                        authority: ctx.accounts.payer.to_account_info(),
                    },
                ),
                to_stakers,
            )?;
        }

        let config = &mut ctx.accounts.config;
        drip_config(config, now)?;
        config.total_burned = config
            .total_burned
            .checked_add(burned)
            .ok_or(HloError::MathOverflow)?;
        config.reward_balance = config
            .reward_balance
            .checked_add(to_stakers)
            .ok_or(HloError::MathOverflow)?;
        config.undripped_rewards = config
            .undripped_rewards
            .checked_add(to_stakers)
            .ok_or(HloError::MathOverflow)?;

        emit!(BuybackRecordedEvent {
            payer: ctx.accounts.payer.key(),
            total_amount: amount,
            burned,
            to_stakers,
            total_burned: config.total_burned,
        });

        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminAction>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        emit!(PausedEvent { paused });
        Ok(())
    }

    pub fn set_poster(ctx: Context<AdminAction>, new_poster: Pubkey) -> Result<()> {
        require!(new_poster != Pubkey::default(), HloError::ZeroPubkey);
        ctx.accounts.config.poster = new_poster;
        emit!(PosterUpdatedEvent { poster: new_poster });
        Ok(())
    }
}

fn drip_config(config: &mut GlobalConfig, now: i64) -> Result<u64> {
    apply_drip(
        config.total_staked,
        &mut config.undripped_rewards,
        &mut config.acc_per_share,
        &mut config.last_drip_ts,
        now,
    )
}

fn settle_user_stake(user_stake: &mut UserStake, acc_per_share: u128) -> Result<()> {
    let accrued = scaled_reward(user_stake.staked, acc_per_share)?;
    let delta = accrued.saturating_sub(user_stake.debt);
    user_stake.owed = user_stake
        .owed
        .checked_add(delta)
        .ok_or(HloError::MathOverflow)?;
    user_stake.debt = accrued;
    Ok(())
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    /// CHECK: Recorded as checkpoint poster pubkey.
    pub poster: UncheckedAccount<'info>,

    /// CHECK: Recorded as treasury pubkey receiving POOL_RESERVE.
    pub treasury: UncheckedAccount<'info>,

    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ HloError::InvalidProgramData
    )]
    pub program: Program<'info, crate::program::Hlo>,

    #[account(
        constraint = program_data.upgrade_authority_address == Some(authority.key()) @ HloError::Unauthorized
    )]
    pub program_data: Account<'info, ProgramData>,

    #[account(
        init,
        payer = authority,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        init,
        payer = authority,
        mint::decimals = HLO_DECIMALS,
        mint::authority = config,
        seeds = [MINT_SEED],
        bump,
    )]
    pub hlo_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = authority,
        token::mint = hlo_mint,
        token::authority = config,
        seeds = [STAKE_VAULT_SEED],
        bump,
    )]
    pub stake_vault: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = authority,
        token::mint = hlo_mint,
        token::authority = config,
        seeds = [REWARD_VAULT_SEED],
        bump,
    )]
    pub reward_vault: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = authority,
        associated_token::mint = hlo_mint,
        associated_token::authority = treasury,
    )]
    pub treasury_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleEpochCheckpoint<'info> {
    pub poster: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = poster @ HloError::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.hlo_mint,
    )]
    pub hlo_mint: Account<'info, Mint>,

    #[account(
        init_if_needed,
        payer = user,
        space = 8 + UserClaim::INIT_SPACE,
        seeds = [CLAIM_SEED, user.key().as_ref()],
        bump,
    )]
    pub user_claim: Account<'info, UserClaim>,

    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = hlo_mint,
        associated_token::authority = user,
    )]
    pub user_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StakeAction<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.stake_vault,
    )]
    pub stake_vault: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = user,
        space = 8 + UserStake::INIT_SPACE,
        seeds = [STAKE_SEED, user.key().as_ref()],
        bump,
    )]
    pub user_stake: Account<'info, UserStake>,

    #[account(
        mut,
        associated_token::mint = config.hlo_mint,
        associated_token::authority = user,
    )]
    pub user_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UnstakeAction<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.stake_vault,
    )]
    pub stake_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [STAKE_SEED, user.key().as_ref()],
        bump = user_stake.bump,
        has_one = user @ HloError::Unauthorized,
    )]
    pub user_stake: Account<'info, UserStake>,

    #[account(
        mut,
        associated_token::mint = config.hlo_mint,
        associated_token::authority = user,
    )]
    pub user_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClaimStakingRewards<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.reward_vault,
    )]
    pub reward_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [STAKE_SEED, user.key().as_ref()],
        bump = user_stake.bump,
        has_one = user @ HloError::Unauthorized,
    )]
    pub user_stake: Account<'info, UserStake>,

    #[account(
        mut,
        associated_token::mint = config.hlo_mint,
        associated_token::authority = user,
    )]
    pub user_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct RecordBuyback<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.hlo_mint,
    )]
    pub hlo_mint: Account<'info, Mint>,

    #[account(
        mut,
        address = config.reward_vault,
    )]
    pub reward_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = hlo_mint,
        associated_token::authority = payer,
    )]
    pub payer_hlo_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct AdminAction<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = authority @ HloError::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,
}
