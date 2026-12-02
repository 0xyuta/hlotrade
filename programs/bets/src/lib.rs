use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod errors;
pub mod events;
pub mod state;

use errors::BetsError;
use events::*;
use state::*;

declare_id!("BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK");

#[program]
pub mod bets {
    use super::*;

    /// Initializes global bets configuration and ensures `fee_recipient`'s USDC ATA exists.
    /// Bound strictly to the program's upgrade authority (`deployer.json`).
    pub fn initialize_bets(
        ctx: Context<InitializeBets>,
        min_stake_usdc: u64,
    ) -> Result<()> {
        require!(ctx.accounts.settler.key() != Pubkey::default(), BetsError::ZeroPubkey);
        require!(
            ctx.accounts.fee_recipient.key() != Pubkey::default(),
            BetsError::ZeroPubkey
        );
        require!(
            min_stake_usdc >= MIN_STAKE_FLOOR_MICRO_USDC,
            BetsError::StakeTooSmall
        );

        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.settler = ctx.accounts.settler.key();
        config.fee_recipient = ctx.accounts.fee_recipient.key();
        config.usdc_mint = ctx.accounts.usdc_mint.key();
        config.next_bet_id = 1;
        config.min_stake_usdc = min_stake_usdc;
        config.paused = false;
        config.bump = ctx.bumps.config;

        emit!(BetsInitializedEvent {
            authority: config.authority,
            settler: config.settler,
            fee_recipient: config.fee_recipient,
            usdc_mint: config.usdc_mint,
            min_stake_usdc,
        });

        Ok(())
    }

    /// Creates a new 1v1 Duel or Group YES/NO bet, locks creator USDC in an escrow vault PDA,
    /// and validates anti-cheat rules (no referee self-betting, valid lock/expiry windows).
    pub fn create_bet(ctx: Context<CreateBet>, params: CreateBetParams) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(!config.paused, BetsError::IsPaused);
        require!(params.stake >= config.min_stake_usdc, BetsError::StakeTooSmall);
        require!(
            params.format == FORMAT_DUEL_1V1 || params.format == FORMAT_GROUP_POT,
            BetsError::InvalidParams
        );
        require!(
            params.mode == MODE_PHOENIX_PRICE || params.mode == MODE_CUSTOM_REFEREE,
            BetsError::InvalidParams
        );
        require!(
            params.creator_side == SIDE_YES || params.creator_side == SIDE_NO,
            BetsError::InvalidSide
        );
        require!(
            !params.title.is_empty() && params.title.len() <= MAX_TITLE_LEN,
            BetsError::InvalidParams
        );

        let now = Clock::get()?.unix_timestamp;
        require!(
            params.lock_time > now && params.expiry_time >= params.lock_time,
            BetsError::InvalidParams
        );

        let creator_key = ctx.accounts.creator.key();
        if params.mode == MODE_PHOENIX_PRICE {
            require!(
                !params.market_symbol.is_empty() && params.market_symbol.len() <= MAX_SYMBOL_LEN,
                BetsError::InvalidParams
            );
            require!(params.target_price_1e6 > 0, BetsError::InvalidParams);
            require!(
                params.comparator == COMP_GTE || params.comparator == COMP_LT,
                BetsError::InvalidParams
            );
            require!(params.referee_count == 0, BetsError::InvalidReferees);
        } else {
            require!(
                params.referee_count == 1 || params.referee_count == 3,
                BetsError::InvalidReferees
            );
            require!(
                params.forfeit_window_secs >= MIN_WINDOW_SECS
                    && params.forfeit_window_secs <= MAX_FORFEIT_WINDOW_SECS
                    && params.referee_timeout_secs >= MIN_WINDOW_SECS
                    && params.referee_timeout_secs <= MAX_REFEREE_TIMEOUT_SECS,
                BetsError::InvalidParams
            );
            let cnt = params.referee_count as usize;
            for i in 0..cnt {
                let r = params.referees[i];
                require!(r != Pubkey::default(), BetsError::InvalidReferees);
                require!(r != creator_key, BetsError::RefereeCannotBet);
                for j in (i + 1)..cnt {
                    require!(r != params.referees[j], BetsError::InvalidReferees);
                }
            }
        }

        let bet_id = config.next_bet_id;
        config.next_bet_id = bet_id.checked_add(1).ok_or(BetsError::MathOverflow)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.creator_usdc_ata.to_account_info(),
                    to: ctx.accounts.escrow_vault.to_account_info(),
                    authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            params.stake,
        )?;

        let bet = &mut ctx.accounts.bet;
        bet.bet_id = bet_id;
        bet.creator = creator_key;
        bet.format = params.format;
        bet.mode = params.mode;
        bet.status = STATUS_OPEN;
        bet.escrow_vault = ctx.accounts.escrow_vault.key();
        bet.title = params.title;
        bet.market_symbol = if params.mode == MODE_PHOENIX_PRICE {
            params.market_symbol
        } else {
            String::new()
        };
        bet.target_price_1e6 = if params.mode == MODE_PHOENIX_PRICE {
            params.target_price_1e6
        } else {
            0
        };
        bet.comparator = params.comparator;
        bet.settled_price_1e6 = 0;
        bet.settled_price_ts = 0;
        bet.duel_stake = params.stake;
        bet.lock_time = params.lock_time;
        bet.expiry_time = params.expiry_time;
        bet.forfeit_window_secs = if params.mode == MODE_CUSTOM_REFEREE {
            params.forfeit_window_secs
        } else {
            0
        };
        bet.referee_timeout_secs = if params.mode == MODE_CUSTOM_REFEREE {
            params.referee_timeout_secs
        } else {
            0
        };
        bet.referees = if params.mode == MODE_CUSTOM_REFEREE {
            params.referees
        } else {
            [Pubkey::default(); 3]
        };
        bet.referee_count = params.referee_count;
        bet.referee_votes = [SIDE_NONE; 3];
        if params.creator_side == SIDE_YES {
            bet.yes_total = params.stake;
            bet.yes_count = 1;
            bet.no_total = 0;
            bet.no_count = 0;
        } else {
            bet.yes_total = 0;
            bet.yes_count = 0;
            bet.no_total = params.stake;
            bet.no_count = 1;
        }
        bet.duel_counterparty = Pubkey::default();
        bet.creator_side = params.creator_side;
        bet.proposed_outcome = SIDE_NONE;
        bet.proposer = Pubkey::default();
        bet.proposer_side = SIDE_NONE;
        bet.proposed_at = 0;
        bet.disputed_at = 0;
        bet.proof_url = String::new();
        bet.winning_side = SIDE_NONE;
        bet.settled_at = 0;
        bet.fee_collected = 0;
        bet.payout_pool = 0;
        bet.total_paid_out = 0;
        bet.claimed_winning_stake = 0;
        bet.bump = ctx.bumps.bet;
        bet.vault_bump = ctx.bumps.escrow_vault;

        let pos = &mut ctx.accounts.creator_position;
        pos.bet_id = bet_id;
        pos.user = creator_key;
        pos.side = params.creator_side;
        pos.amount = params.stake;
        pos.claimed = false;
        pos.bump = ctx.bumps.creator_position;

        emit!(BetCreatedEvent {
            bet_id,
            creator: creator_key,
            format: bet.format,
            mode: bet.mode,
            creator_side: bet.creator_side,
            stake: params.stake,
            lock_time: bet.lock_time,
            expiry_time: bet.expiry_time,
        });

        Ok(())
    }

    /// Joins an open bet (strictly 1 position per wallet via `init`; referee wallets forbidden).
    pub fn join_bet(ctx: Context<JoinBet>, bet_id: u64, side: u8, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, BetsError::IsPaused);

        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.status == STATUS_OPEN, BetsError::BetNotOpen);
        require!(side == SIDE_YES || side == SIDE_NO, BetsError::InvalidSide);

        let now = Clock::get()?.unix_timestamp;
        require!(now < bet.lock_time, BetsError::LockTimePassed);

        let user_key = ctx.accounts.user.key();
        require!(!bet.is_referee(&user_key), BetsError::RefereeCannotBet);

        if bet.format == FORMAT_DUEL_1V1 {
            require!(user_key != bet.creator, BetsError::SelfDuelForbidden);
            require!(
                bet.duel_counterparty == Pubkey::default()
                    && side != bet.creator_side
                    && amount == bet.duel_stake,
                BetsError::InvalidDuelMatch
            );
            bet.duel_counterparty = user_key;
            bet.status = STATUS_LOCKED;
        } else {
            require!(amount >= config.min_stake_usdc, BetsError::StakeTooSmall);
        }

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_usdc_ata.to_account_info(),
                    to: ctx.accounts.escrow_vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;

        if side == SIDE_YES {
            bet.yes_total = bet.yes_total.checked_add(amount).ok_or(BetsError::MathOverflow)?;
            bet.yes_count = bet.yes_count.checked_add(1).ok_or(BetsError::MathOverflow)?;
        } else {
            bet.no_total = bet.no_total.checked_add(amount).ok_or(BetsError::MathOverflow)?;
            bet.no_count = bet.no_count.checked_add(1).ok_or(BetsError::MathOverflow)?;
        }

        let pos = &mut ctx.accounts.position;
        pos.bet_id = bet_id;
        pos.user = user_key;
        pos.side = side;
        pos.amount = amount;
        pos.claimed = false;
        pos.bump = ctx.bumps.position;

        emit!(BetJoinedEvent {
            bet_id,
            user: user_key,
            side,
            amount,
            yes_total: bet.yes_total,
            no_total: bet.no_total,
            status: bet.status,
        });

        Ok(())
    }

    /// Mode A — Settles a Phoenix Price bet using the Phoenix Mark Price at or after expiry.
    /// Transfers 2% fee immediately to `fee_recipient` and unlocks 98% `payout_pool`.
    pub fn settle_price_bet(
        ctx: Context<SettlePriceBet>,
        bet_id: u64,
        mark_price_1e6: u64,
        price_ts: i64,
    ) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.mode == MODE_PHOENIX_PRICE, BetsError::WrongResolutionMode);
        require!(
            bet.status == STATUS_OPEN || bet.status == STATUS_LOCKED,
            BetsError::InvalidState
        );
        require!(bet.yes_total > 0 && bet.no_total > 0, BetsError::OneSidedBet);
        require!(mark_price_1e6 > 0, BetsError::InvalidParams);

        let now = Clock::get()?.unix_timestamp;
        require!(now >= bet.expiry_time, BetsError::NotExpiredYet);
        require!(
            price_ts >= bet.expiry_time && price_ts <= now.saturating_add(MAX_FUTURE_PRICE_SKEW_SECS),
            BetsError::InvalidPriceTimestamp
        );

        let yes_wins = match bet.comparator {
            COMP_GTE => mark_price_1e6 >= bet.target_price_1e6,
            COMP_LT => mark_price_1e6 < bet.target_price_1e6,
            _ => return err!(BetsError::InvalidParams),
        };
        let winning_side = if yes_wins { SIDE_YES } else { SIDE_NO };
        bet.settled_price_1e6 = mark_price_1e6;
        bet.settled_price_ts = price_ts;

        finalize_settlement(
            bet,
            &ctx.accounts.escrow_vault,
            &ctx.accounts.fee_recipient_usdc_ata,
            &ctx.accounts.token_program,
            winning_side,
            now,
        )
    }

    /// Mode B — Any bettor proposes an outcome after expiry (optional proof link).
    pub fn propose_outcome(
        ctx: Context<ProposeOutcome>,
        bet_id: u64,
        outcome: u8,
        proof_url: String,
    ) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.mode == MODE_CUSTOM_REFEREE, BetsError::WrongResolutionMode);
        require!(
            bet.status == STATUS_OPEN || bet.status == STATUS_LOCKED,
            BetsError::InvalidState
        );
        require!(bet.yes_total > 0 && bet.no_total > 0, BetsError::OneSidedBet);
        require!(outcome == SIDE_YES || outcome == SIDE_NO, BetsError::InvalidSide);
        require!(proof_url.len() <= MAX_PROOF_LEN, BetsError::InvalidParams);

        let now = Clock::get()?.unix_timestamp;
        require!(now >= bet.expiry_time, BetsError::NotExpiredYet);

        let pos = &ctx.accounts.proposer_position;
        require!(pos.bet_id == bet_id && pos.amount > 0, BetsError::Unauthorized);

        bet.status = STATUS_PROPOSED;
        bet.proposed_outcome = outcome;
        bet.proposer = ctx.accounts.proposer.key();
        bet.proposer_side = pos.side;
        bet.proposed_at = now;
        bet.proof_url = proof_url;

        emit!(OutcomeProposedEvent {
            bet_id,
            proposer: bet.proposer,
            proposed_outcome: outcome,
            proposed_at: now,
        });

        Ok(())
    }

    /// Mode B — Confirm (2-party instant handshake ONLY) or Dispute (escalates directly to locked Referee).
    /// Disagreement NEVER triggers a refund.
    pub fn respond_outcome(
        ctx: Context<RespondOutcome>,
        bet_id: u64,
        agree: bool,
    ) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.mode == MODE_CUSTOM_REFEREE, BetsError::WrongResolutionMode);
        require!(bet.status == STATUS_PROPOSED, BetsError::InvalidState);

        let responder_key = ctx.accounts.responder.key();
        let pos = &ctx.accounts.responder_position;
        require!(pos.bet_id == bet_id && pos.amount > 0, BetsError::Unauthorized);

        let now = Clock::get()?.unix_timestamp;

        if agree {
            // Strict anti-$1-collusion guard: instant confirm is allowed ONLY in 2-party bets
            require!(
                bet.yes_count == 1 && bet.no_count == 1,
                BetsError::InstantAgreeOnlyTwoParty
            );
            require!(pos.side != bet.proposer_side, BetsError::MustBeOppositeSide);
            let winning_side = bet.proposed_outcome;
            finalize_settlement(
                bet,
                &ctx.accounts.escrow_vault,
                &ctx.accounts.fee_recipient_usdc_ata,
                &ctx.accounts.token_program,
                winning_side,
                now,
            )
        } else {
            require!(responder_key != bet.proposer, BetsError::ProposerCannotDispute);
            bet.status = STATUS_DISPUTED;
            bet.disputed_at = now;
            emit!(OutcomeDisputedEvent {
                bet_id,
                disputer: responder_key,
                disputed_at: now,
            });
            Ok(())
        }
    }

    /// Mode B — Permissionless crank: if nobody disputes a proposal within `forfeit_window_secs`,
    /// settles automatically in favor of `proposed_outcome`.
    pub fn finalize_silence_forfeit(
        ctx: Context<FinalizeSilenceForfeit>,
        bet_id: u64,
    ) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.mode == MODE_CUSTOM_REFEREE, BetsError::WrongResolutionMode);
        require!(bet.status == STATUS_PROPOSED, BetsError::InvalidState);

        let now = Clock::get()?.unix_timestamp;
        let deadline = bet
            .proposed_at
            .checked_add(bet.forfeit_window_secs)
            .ok_or(BetsError::MathOverflow)?;
        require!(now >= deadline, BetsError::ForfeitWindowNotOver);

        let winning_side = bet.proposed_outcome;
        finalize_settlement(
            bet,
            &ctx.accounts.escrow_vault,
            &ctx.accounts.fee_recipient_usdc_ata,
            &ctx.accounts.token_program,
            winning_side,
            now,
        )
    }

    /// Mode B — Locked non-betting Referee votes (1-of-1 or 2-of-3 majority settles immediately).
    /// Allowed when `Disputed`, or after expiry on multi-party GroupPots (`yes_count > 1 || no_count > 1`).
    pub fn referee_vote(ctx: Context<RefereeVote>, bet_id: u64, outcome: u8) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(bet.mode == MODE_CUSTOM_REFEREE, BetsError::WrongResolutionMode);
        require!(outcome == SIDE_YES || outcome == SIDE_NO, BetsError::InvalidSide);
        require!(bet.yes_total > 0 && bet.no_total > 0, BetsError::OneSidedBet);

        let now = Clock::get()?.unix_timestamp;
        let multi_party = bet.yes_count > 1 || bet.no_count > 1;
        let can_vote = bet.status == STATUS_DISPUTED
            || (multi_party
                && now >= bet.expiry_time
                && (bet.status == STATUS_OPEN || bet.status == STATUS_LOCKED || bet.status == STATUS_PROPOSED));
        require!(can_vote, BetsError::InvalidState);

        let ref_key = ctx.accounts.referee.key();
        let idx = bet.referee_index(&ref_key).ok_or(BetsError::Unauthorized)?;
        require!(bet.referee_votes[idx] == SIDE_NONE, BetsError::AlreadyVoted);

        bet.referee_votes[idx] = outcome;
        emit!(RefereeVotedEvent {
            bet_id,
            referee: ref_key,
            outcome,
        });

        let cnt = (bet.referee_count as usize).min(3);
        let majority = (cnt / 2) + 1;
        let tally = (0..cnt).filter(|&i| bet.referee_votes[i] == outcome).count();

        if tally >= majority {
            finalize_settlement(
                bet,
                &ctx.accounts.escrow_vault,
                &ctx.accounts.fee_recipient_usdc_ata,
                &ctx.accounts.token_program,
                outcome,
                now,
            )?;
        }

        Ok(())
    }

    /// Permissionless refund trigger strictly limited to unmatched/one-sided bets past `lock_time`
    /// or emergency Referee/proposal ghost timeouts. Deducts 1% fee, returns 99% (0 HLO rewards).
    pub fn trigger_refund(ctx: Context<TriggerRefund>, bet_id: u64) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(
            bet.status != STATUS_SETTLED && bet.status != STATUS_REFUNDED,
            BetsError::InvalidState
        );

        let now = Clock::get()?.unix_timestamp;
        let one_sided_past_lock = bet.status == STATUS_OPEN
            && now >= bet.lock_time
            && (bet.yes_total == 0 || bet.no_total == 0);
        let referee_ghosted = bet.mode == MODE_CUSTOM_REFEREE
            && bet.status == STATUS_DISPUTED
            && now >= bet.disputed_at.saturating_add(bet.referee_timeout_secs);
        let unproposed_timeout = bet.mode == MODE_CUSTOM_REFEREE
            && (bet.status == STATUS_OPEN || bet.status == STATUS_LOCKED)
            && now
                >= bet
                    .expiry_time
                    .saturating_add(bet.forfeit_window_secs)
                    .saturating_add(bet.referee_timeout_secs);
        let price_settler_ghosted = bet.mode == MODE_PHOENIX_PRICE
            && (bet.status == STATUS_OPEN || bet.status == STATUS_LOCKED)
            && now >= bet.expiry_time.saturating_add(MAX_FORFEIT_WINDOW_SECS);

        require!(
            one_sided_past_lock || referee_ghosted || unproposed_timeout || price_settler_ghosted,
            BetsError::RefundNotEligible
        );

        let total_pot = bet.total_pot()?;
        let (fee, payout_pool) = split_fee(total_pot, REFUND_FEE_BPS)?;

        let id_bytes = bet.bet_id.to_le_bytes();
        let bump = bet.bump;
        let signer_seeds: &[&[&[u8]]] = &[&[BET_SEED, &id_bytes, &[bump]]];

        if fee > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.escrow_vault.to_account_info(),
                        to: ctx.accounts.fee_recipient_usdc_ata.to_account_info(),
                        authority: bet.to_account_info(),
                    },
                    signer_seeds,
                ),
                fee,
            )?;
        }

        bet.status = STATUS_REFUNDED;
        bet.settled_at = now;
        bet.fee_collected = fee;
        bet.payout_pool = payout_pool;

        emit!(BetRefundedEvent {
            bet_id: bet.bet_id,
            yes_total: bet.yes_total,
            no_total: bet.no_total,
            fee_collected: fee,
            payout_pool,
            refunded_at: now,
        });

        Ok(())
    }

    /// Permissionless payout claim: anyone (winner, depositor, or worker crank) can push exact USDC
    /// strictly into `recipient`'s ATA, creating the ATA idempotently and draining rounding dust to 0.
    pub fn claim_payout(ctx: Context<ClaimPayout>, bet_id: u64) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        require!(bet.bet_id == bet_id, BetsError::InvalidParams);
        require!(
            bet.status == STATUS_SETTLED || bet.status == STATUS_REFUNDED,
            BetsError::InvalidState
        );

        let pos = &mut ctx.accounts.position;
        require!(pos.bet_id == bet_id, BetsError::InvalidParams);
        require!(!pos.claimed, BetsError::AlreadyClaimed);

        let is_refund = bet.status == STATUS_REFUNDED;
        let total_eligible = if is_refund {
            bet.total_pot()?
        } else {
            require!(pos.side == bet.winning_side, BetsError::NotEligibleForPayout);
            if bet.winning_side == SIDE_YES {
                bet.yes_total
            } else {
                bet.no_total
            }
        };

        let (payout, claimed_after) = compute_payout(
            pos.amount,
            total_eligible,
            bet.payout_pool,
            bet.total_paid_out,
            bet.claimed_winning_stake,
        )?;

        pos.claimed = true;
        bet.claimed_winning_stake = claimed_after;
        bet.total_paid_out = bet
            .total_paid_out
            .checked_add(payout)
            .ok_or(BetsError::MathOverflow)?;

        let id_bytes = bet.bet_id.to_le_bytes();
        let bump = bet.bump;
        let signer_seeds: &[&[&[u8]]] = &[&[BET_SEED, &id_bytes, &[bump]]];

        if payout > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.escrow_vault.to_account_info(),
                        to: ctx.accounts.recipient_usdc_ata.to_account_info(),
                        authority: bet.to_account_info(),
                    },
                    signer_seeds,
                ),
                payout,
            )?;
        }

        emit!(PayoutClaimedEvent {
            bet_id,
            recipient: pos.user,
            amount: payout,
            is_refund,
        });

        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminBetsAction>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn set_settler(ctx: Context<AdminBetsAction>, new_settler: Pubkey) -> Result<()> {
        require!(new_settler != Pubkey::default(), BetsError::ZeroPubkey);
        ctx.accounts.config.settler = new_settler;
        Ok(())
    }
}

fn finalize_settlement<'info>(
    bet: &mut Account<'info, Bet>,
    escrow_vault: &Account<'info, TokenAccount>,
    fee_recipient_usdc_ata: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    winning_side: u8,
    now: i64,
) -> Result<()> {
    let total_pot = bet.total_pot()?;
    let (fee, payout_pool) = split_fee(total_pot, SETTLE_FEE_BPS)?;

    let id_bytes = bet.bet_id.to_le_bytes();
    let bump = bet.bump;
    let signer_seeds: &[&[&[u8]]] = &[&[BET_SEED, &id_bytes, &[bump]]];

    if fee > 0 {
        token::transfer(
            CpiContext::new_with_signer(
                token_program.to_account_info(),
                Transfer {
                    from: escrow_vault.to_account_info(),
                    to: fee_recipient_usdc_ata.to_account_info(),
                    authority: bet.to_account_info(),
                },
                signer_seeds,
            ),
            fee,
        )?;
    }

    bet.status = STATUS_SETTLED;
    bet.winning_side = winning_side;
    bet.settled_at = now;
    bet.fee_collected = fee;
    bet.payout_pool = payout_pool;

    emit!(BetSettledEvent {
        bet_id: bet.bet_id,
        winning_side,
        yes_total: bet.yes_total,
        no_total: bet.no_total,
        fee_collected: fee,
        payout_pool,
        settled_price_1e6: bet.settled_price_1e6,
        settled_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct InitializeBets<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    /// CHECK: Settler pubkey authorized for Phoenix Mark Price settlements.
    pub settler: UncheckedAccount<'info>,

    /// CHECK: Fee recipient pubkey (builder wallet receiving 2% / 1% USDC fees).
    pub fee_recipient: UncheckedAccount<'info>,

    pub usdc_mint: Account<'info, Mint>,

    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ BetsError::InvalidProgramData
    )]
    pub program: Program<'info, crate::program::Bets>,

    #[account(
        constraint = program_data.upgrade_authority_address == Some(authority.key()) @ BetsError::Unauthorized
    )]
    pub program_data: Account<'info, ProgramData>,

    #[account(
        init,
        payer = authority,
        space = 8 + BetsConfig::INIT_SPACE,
        seeds = [BETS_CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        init_if_needed,
        payer = authority,
        associated_token::mint = usdc_mint,
        associated_token::authority = fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CreateBet<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        mut,
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = creator,
        space = 8 + Bet::INIT_SPACE,
        seeds = [BET_SEED, config.next_bet_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        init,
        payer = creator,
        token::mint = usdc_mint,
        token::authority = bet,
        seeds = [BET_VAULT_SEED, config.next_bet_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = creator,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, config.next_bet_id.to_le_bytes().as_ref(), creator.key().as_ref()],
        bump,
    )]
    pub creator_position: Account<'info, Position>,

    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = creator,
    )]
    pub creator_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct JoinBet<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = user,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, bet_id.to_le_bytes().as_ref(), user.key().as_ref()],
        bump,
    )]
    pub position: Account<'info, Position>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = user,
    )]
    pub user_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct SettlePriceBet<'info> {
    pub settler: Signer<'info>,

    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
        has_one = settler @ BetsError::Unauthorized,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = config.fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct ProposeOutcome<'info> {
    pub proposer: Signer<'info>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        seeds = [POSITION_SEED, bet_id.to_le_bytes().as_ref(), proposer.key().as_ref()],
        bump = proposer_position.bump,
        constraint = proposer_position.user == proposer.key() @ BetsError::Unauthorized,
    )]
    pub proposer_position: Account<'info, Position>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct RespondOutcome<'info> {
    pub responder: Signer<'info>,

    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        seeds = [POSITION_SEED, bet_id.to_le_bytes().as_ref(), responder.key().as_ref()],
        bump = responder_position.bump,
        constraint = responder_position.user == responder.key() @ BetsError::Unauthorized,
    )]
    pub responder_position: Account<'info, Position>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = config.fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct FinalizeSilenceForfeit<'info> {
    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = config.fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct RefereeVote<'info> {
    pub referee: Signer<'info>,

    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = config.fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct TriggerRefund<'info> {
    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = config.usdc_mint,
        associated_token::authority = config.fee_recipient,
    )]
    pub fee_recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(bet_id: u64)]
pub struct ClaimPayout<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: Verified via `position.user == recipient.key()`.
    pub recipient: UncheckedAccount<'info>,

    #[account(
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, BetsConfig>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [BET_SEED, bet_id.to_le_bytes().as_ref()],
        bump = bet.bump,
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        address = bet.escrow_vault,
    )]
    pub escrow_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [POSITION_SEED, bet_id.to_le_bytes().as_ref(), recipient.key().as_ref()],
        bump = position.bump,
        constraint = position.user == recipient.key() @ BetsError::Unauthorized,
    )]
    pub position: Account<'info, Position>,

    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = usdc_mint,
        associated_token::authority = recipient,
    )]
    pub recipient_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminBetsAction<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [BETS_CONFIG_SEED],
        bump = config.bump,
        has_one = authority @ BetsError::Unauthorized,
    )]
    pub config: Account<'info, BetsConfig>,
}

#[cfg(test)]
mod tests {
    use super::state::*;

    #[test]
    fn fee_splits_and_dust_free_group_payouts_drain_to_zero() {
        // 3 winners on YES with uneven stakes ($1, $1, $1) splitting 98% of $10 pot ($9.80 = 9_800_000)
        // 9_800_000 / 3 = 3_266_666 each -> leaves 2 micro-USDC dust; last claimer sweeps exact residual -> 0 left!
        let total_pot = 10_000_000u64;
        let (fee, pool) = split_fee(total_pot, SETTLE_FEE_BPS).unwrap();
        assert_eq!(fee, 200_000);
        assert_eq!(pool, 9_800_000);

        let total_yes = 3_000_000u64;
        let (p1, c1) = compute_payout(1_000_000, total_yes, pool, 0, 0).unwrap();
        let (p2, c2) = compute_payout(1_000_000, total_yes, pool, p1, c1).unwrap();
        let (p3, c3) = compute_payout(1_000_000, total_yes, pool, p1 + p2, c2).unwrap();
        assert_eq!(p1, 3_266_666);
        assert_eq!(p2, 3_266_666);
        assert_eq!(p3, 3_266_668); // exact +2 dust sweep
        assert_eq!(p1 + p2 + p3, pool);
        assert_eq!(c3, total_yes);

        // Refund 1% fee / 99% pool
        let (rfee, rpool) = split_fee(total_pot, REFUND_FEE_BPS).unwrap();
        assert_eq!(rfee, 100_000);
        assert_eq!(rpool, 9_900_000);
    }
}
