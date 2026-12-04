# HLO on Solana — Social Predictions Powered by Phoenix Prices & Missed-Call Mining

**Intro Site:** https://hlotrade.xyz  
**Live Devnet App:** https://app.hlotrade.xyz  
**Solana Actions (Blinks) Root:** https://app.hlotrade.xyz/actions.json  
**Live R2 Rewards Feed:** https://app.hlotrade.xyz/rewards/devnet/latest.json  
**Live Predictions Feed:** https://app.hlotrade.xyz/rewards/devnet/bets/index.json  

> *"Predict anything with friends. Win the pot, or mine HLO."*

HLO is a consumer-grade social prediction app on Solana where anyone creates a **1-on-1 Matchup** or **Group Pool** YES/NO prediction in 15 seconds, shares a **Solana Blink** (`/predict/:id`) or auto-generated **1200×675 PNG Challenge Card** into iMessage, WhatsApp, Telegram, or X, settles trustlessly via **115 live Phoenix Mark Prices** (Crypto, US Equities, Commodities, FX, Pre-IPO) or a **locked friend Referee** (1 or 2-of-3), and runs HLO's **Model A Smooth Missed-Call Mining & Hourly Buyback-Burn** engine underneath.

---

## Hackathon Scope Disclosure (Solana Perps & Prediction Markets Hackathon, Dec 2–8, 2026)

- **Reused from prior HLO work:** The Halo mark identity, 90/10 claim-refining economic concept, and Cloudflare R2 static Merkle publishing architecture.
- **Newly built natively for Solana during the hackathon (Dec 2–8, 2026):**
  - `programs/bets/` — Native Anchor 0.32.1 non-custodial USDC prediction escrow program: **1-on-1 Matchup** & **Group Pool** formats, **Mode A** (Phoenix Mark Price auto-settlement across 115 markets with strict timestamp window + 7-day settler safety hatch) and **Mode B** (mutual proposal -> 24h silence forfeit OR dispute -> locked 1 or 2-of-3 referee voting), anti-cheat guards (no referee self-participation, creator-only mutual confirmations, 1% unmatched refund strictly excluded from emissions).
  - `programs/hlo/` — Native Anchor 0.32.1 / SPL Token program (`Model A Smooth`): 9-decimal 5,000,000-cap SPL mint, upgrade-authority-bound `initialize`, strict monotonic `settle_epoch_checkpoint` enforcing on-chain `E_bound = min(62.5 HLO, floor(0.50 × F / max(P, $0.05)))`, domain-separated SHA-256 Merkle `claim` (90% minted / 10% refining), `record_buyback` (90% permanent SPL burn expanding supply room / 10% 24-hour tail-drip staking), and no-lock `stake` / `unstake` / `claim_staking_rewards`.
  - `calc/` — Deterministic TypeScript engine (`@hlo/calc` v0.2.0): exact integer Model A Smooth bounds, missed-call per-prediction weighting (`w = floor(f × 10^9 × s_u / L)`), SHA-256 blockhash vault pops (`1 in 60` active epochs), and domain-separated SHA-256 Merkle trees verified 1:1 with Rust.
  - `ops/` — Decoupled Solana services: continuous 10s worker (`bet-worker.ts`) polling 115 live Phoenix Mark Prices (`@ellipsis-labs/rise`), auto-settling expired Mode A predictions, pushing payouts, publishing R2 JSON + fresh blockhash snapshots, and settling epochs 1-by-1; standalone hourly buyback cron (`cron-buyback.ts`) with dynamic-vault Raydium CPMM `swap_base_input` + strict `minOut` slippage protection.
  - `app/` — Consumer web app + Cloudflare Worker (Light & Dark mode, plus the dark intro site at `https://hlotrade.xyz`): Wallet Standard (Solflare / Phantom / Backpack), 3-step `New Prediction` wizard with custom date/time picker, `/predict/:id` friend landing page with 4-step tracker & collapsible `On-Chain Proof & Details` drawer, pure client-side HTML5 `<canvas>` 1200×675 Challenge & Result PNG card generator, server-generated `1200×630` per-prediction Open Graph / X PNG cards, Solana Actions v2 Blinks (`/actions.json`, `/api/actions/bet/:id`), lean `@solana/kit` program clients (zero `@coral-xyz/anchor` browser bundle), 1-click rate-limited Devnet `$1,000` play-dollar faucet, and simplified `Rewards` / `Explore` / `About` / `Swap` screens.

---

## 60-Second Solflare Judge Quickstart (Solana Devnet — $0 Real Spend)

1. Switch **Solflare** (or Phantom / Backpack) to **Solana Devnet** (ensure a tiny amount of Devnet SOL for gas from `https://faucet.solana.com`).
2. Open **https://app.hlotrade.xyz** (note the **Devnet Demo** pill in the top bar) and click **Connect**.
3. Click **Get Free $1,000 Play Dollars** (or **Free Play $** in the top bar) to mint 1,000 Devnet test-USDC directly to your wallet in 1 click.
4. Pick any live open seeded prediction on the home feed (active through Dec 17) — e.g.:
   - **#5 (`SOL` 1-on-1 Matchup, $25):** https://app.hlotrade.xyz/predict/5
   - **#6 (`NVDA` Group Pool, $10+):** https://app.hlotrade.xyz/predict/6
   - **#7 (`GOLD` 1-on-1 Matchup, $15):** https://app.hlotrade.xyz/predict/7
   - **#8 (Friend 1-on-1 Matchup, $10):** https://app.hlotrade.xyz/predict/8
   - **#9 (Friend Group Pool, $5+):** https://app.hlotrade.xyz/predict/9
5. Click **Back NO ($25)** or **Predict YES / NO**, sign in Solflare, or click **+ New Prediction** to create your own 2-minute live price prediction across 115 Phoenix markets and download/copy your **1200×675 Challenge PNG Card**!
6. Visit **Rewards** (compact `The Vault` & `Swap HLO` tiles, SHA-256 Merkle claim, and no-lock Staking), **Explore** (live protocol stats, 6,250 × P hourly pool progress bar, recent epochs, `Protocol & buybacks`, and settled prediction receipts), **About** (`/about` chaptered guide with live on-chain supply/burn/stake counters), and **Swap HLO** (live Raydium Devnet CPMM `Devnet-USDC <-> HLO` at `~$0.05/HLO`).

---

## Model A Smooth Tokenomics (Two Separate Buckets)

HLO separates **collected USDC fees** from **newly minted HLO** so the token is mathematically **net-deflationary at every volume**:

### Bucket 1 — 2% Settled Prediction Fees (Hourly Buyback Cron, Zero Instant Buyback)
- Every settled prediction distributes **98%** of the pot to the winning side and collects a flat **2%** fee (`F`).
- Fees accumulate in `fee_recipient` and sweep via a standalone hourly cron (`ops/src/cron-buyback.ts`) — **never mid-settlement** (preventing sandwich/MEV attacks):
  - **10%** -> Treasury / operations
  - **90%** -> Market buyback of HLO on Solana (Jupiter / direct dynamic-vault Raydium CPMM with strict `minOut`) -> `record_buyback`:
    - **90% of bought HLO** is **permanently SPL-burned** (re-opening mint headroom under the 5M hard cap)
    - **10% of bought HLO** enters the staking reward vault and drips smoothly over **24 hours** to no-lock stakers
- **1% unmatched refunds** go strictly to operations and emit **0 HLO** and **0 vault points**.

### Bucket 2 — Newly Minted HLO (Missed Calls & The Vault Only)
- **Hard Supply Cap:** `5,000,000 HLO` (9 decimals; `10,000 HLO` initial pool liquidity seed).
- **Only missed calls mine HLO:** Winners already receive 98% of the USDC pot and earn strictly `0 HLO`.
- **Smooth Hourly Formula** (`5-min Devnet demo clock` / `1-hour production`):
  - Effective price floor: `P_eff = max(P_HLO, $0.05)`
  - Missed-call emission bound: `E = min(62.5 HLO, floor(0.50 × F / P_eff))` (up to `1,500 HLO/day`; quiet epochs emit `0 HLO`)
  - Rolling vault contribution: `+10%` of `E` (up to `6.25 HLO/hour`) into **the vault**
- **The Vault (`1 in 60` active epochs):** Every active epoch checks the Solana blockhash; when **the vault pops**, 90% distributes proportionally across everyone holding missed-call vault points since the last pop (10% stays to seed the next cycle).
- **90/10 Claim Refining:** Claiming verifies a domain-separated SHA-256 Merkle proof on-chain, mints **90%** immediately to the user's wallet, and credits **10%** to remaining unclaimed holders.
- **Always Net-Deflationary:** Hourly buyback burns `0.81 × F / P` HLO while maximum minting (missed calls + vault) caps at `0.55 × F / max(P, $0.05)` HLO. In our live Devnet E2E proof below, `$1.70` in fees burned **`27.39 HLO`** against **`17.60 HLO`** max emitted (**`-9.79 HLO` net supply reduction**).

### Anti-Cheat & Safety Guarantees
- **No referee self-participation:** Referees are locked immutably at creation (1 or 3 unique wallets) and blocked on-chain from creating or joining the prediction.
- **No zero-fee wash farming:** Unmatched or timed-out predictions return 99% (1% fee) and earn strictly `0 HLO` and `0 vault points`.
- **No silent stalling:** Mode B supports mutual confirmation, silence-forfeit after `forfeit_window_secs`, dispute escalation to referees, and refund fallback if referees ghost past `referee_timeout_secs`; Mode A includes a 7-day permissionless refund safety hatch if an oracle feed ever goes offline.
- **Non-custodial Blinks:** `POST /api/actions/bet/:id` validates open status, lock window, side, exact matchup stake, referee exclusion, and duplicate position, returning an unsigned v0 `[ComputeBudget, join_bet]` transaction (`<= 1232` bytes, zero server signing).

---

## Live Solana Devnet Addresses

| Component | Devnet Address | Solscan |
| --- | --- | --- |
| HLO Tokenomics Program (`programs/hlo`) | `7bWfaD7FxKHdpoCa3UrQieWufbSnAYo52AZyaoFXU7V6` | [Account](https://solscan.io/account/7bWfaD7FxKHdpoCa3UrQieWufbSnAYo52AZyaoFXU7V6?cluster=devnet) |
| Prediction Escrow Program (`programs/bets`) | `BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK` | [Account](https://solscan.io/account/BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK?cluster=devnet) |
| HLO SPL Mint (9 dec, 5M hard cap) | `H5NDUj5UwdcgMbyh2vdtmi5RnYgiN41N9i3YQu79tTbd` | [Token](https://solscan.io/token/H5NDUj5UwdcgMbyh2vdtmi5RnYgiN41N9i3YQu79tTbd?cluster=devnet) |
| Devnet Test-USDC Mint (6 dec) | `BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf` | [Token](https://solscan.io/token/BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf?cluster=devnet) |
| GlobalConfig PDA | `AGT2MkS2Dr9A47DdxZbZqy5tnGZi1Ry99Z5iwRc2XC3R` | [Account](https://solscan.io/account/AGT2MkS2Dr9A47DdxZbZqy5tnGZi1Ry99Z5iwRc2XC3R?cluster=devnet) |
| BetsConfig PDA | `2GS9QUzGqpmAq5QH34xaVacoGPxszKZPfEDxSFyhAoU7` | [Account](https://solscan.io/account/2GS9QUzGqpmAq5QH34xaVacoGPxszKZPfEDxSFyhAoU7?cluster=devnet) |
| Stake Vault PDA | `DJgrxqZ8EZqbFkbtSTcqzPUJYXJyJjNRq2FJgEKo5TVs` | [Account](https://solscan.io/account/DJgrxqZ8EZqbFkbtSTcqzPUJYXJyJjNRq2FJgEKo5TVs?cluster=devnet) |
| Reward Vault PDA | `C3bv4Wjru75doKFp34Vszj5u7kztrjSx5aw7U5dTpUH` | [Account](https://solscan.io/account/C3bv4Wjru75doKFp34Vszj5u7kztrjSx5aw7U5dTpUH?cluster=devnet) |
| Raydium Devnet CPMM Program | `CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW` | [Account](https://solscan.io/account/CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW?cluster=devnet) |
| Raydium `Devnet-USDC / HLO` Pool (`500 USDC / 10,000 HLO`) | `2rfLgRmQpikQXFe6K5Fy8RJ8cXYZhuGXyFyxnt2dNBN9` | [Account](https://solscan.io/account/2rfLgRmQpikQXFe6K5Fy8RJ8cXYZhuGXyFyxnt2dNBN9?cluster=devnet) |

---

## Verified End-to-End Devnet Transaction Proofs

Every core mechanic below was executed live on Solana Devnet with our continuously running worker (`hlo-solana-devnet-worker`) and standalone buyback cron:

| Flow | Verification Summary | Solscan Devnet Tx |
| --- | --- | --- |
| **Mode A — Live Price Create (#2)** | `$25` 1-on-1 Matchup: `"SOL finishes above $64.2"` (YES) | [2Jx4DM4…US33DshW9](https://solscan.io/tx/2Jx4DM4vmYBa9s8bZ4cWmvYNn66T332tS9bk6eNzDSXcfFGEuwAaFkgW5eEj4yHNV8ktCiazEjrrek1US33DshW9?cluster=devnet) |
| **Mode A — Opponent Join (#2)** | Opponent backs NO (`$25`, `$50` locked pot) | [2aeueDu…XDCLgZk](https://solscan.io/tx/2aeueDuwD4xnCi6wHAyaqaui3AxG2obUCFn7kfj8mc6quJDegy5szFEn8zC5wNviRy18vxQxqbqqWu6qtXDCLgZk?cluster=devnet) |
| **Mode A — Worker Auto-Settle (#2)** | Settled automatically on live Phoenix SOL Mark `$71.33` (`YES` wins, `$1.00` fee) | [4dorHuW…1m1AxDCoX](https://solscan.io/tx/4dorHuW5gCm9CbgUumdZtBWSsaFD96FxbWtHbo693W1GZ3ccMQZrjaYAWk8zMqw8Cp4QMRnxPMQc2BZ1m1AxDCoX?cluster=devnet) |
| **Mode A — Worker Auto-Payout (#2)** | `98%` (`$49.00` USDC) pushed automatically to winner | [crfMUM3…Ck4kL63YDy](https://solscan.io/tx/crfMUM3J6Sngezhkp6XJnkdFS6TzFHbudD2ctSPjWSfmxfJ3FjAx99TzQ3mQQMYvRKqGsJgvNyEo6Ck4kL63YDy?cluster=devnet) |
| **Mode B — Friend Create & Join (#3)** | `$15` 1-on-1 Matchup with locked Referee (`$30` pot) | [5VWwUi2…5etXEf41kND](https://solscan.io/tx/5VWwUi2w8vEd7PaT4tpShjh7ehsE6DBEsxoYVv1AUjVVVJRGGPnaxCBHiJVZc7wWHRY6P8bF5K6CK5etXEf41kND?cluster=devnet) · [2rk9mXZ…zZKftMTfz](https://solscan.io/tx/2rk9mXZGV56KtrH1FBMMBwSKJwxmG5NHgsxNDc1Myru6eNuk3WFycpqYs54NcsnQUfuvEUjo8fnvQbNzZKftMTfz?cluster=devnet) |
| **Mode B — Propose & Dispute (#3)** | Creator proposes YES; opponent clicks **Disagree** -> `Disputed` (zero refund) | [3nDwDoq…1GFsRsoo](https://solscan.io/tx/3nDwDoqad7zkYpVanVGiPMJVgsmFxAj7D7AmacbfBDtz5ViYMkYvJRTcaFgZ9Rw5JFirFiMADth7Sf9c1GFsRsoo?cluster=devnet) · [3JCAzH3…Uw5EC5eD](https://solscan.io/tx/3JCAzH3bq9LxbgqmVBY8fp8ER9CVGs5RpGu1UUCHQpYwzhHG9MkwS9RZxYEXg3JPzmod5CDJaaSYPrZvUw5EC5eD?cluster=devnet) |
| **Mode B — Referee Decision & Payout (#3)** | Locked referee votes `YES` (`$0.60` fee); winner receives `98%` (`$29.40` USDC) | [27nANcW…T8XWx1vv2](https://solscan.io/tx/27nANcWzP1geV4iNMW4s23Bt3ABKM4XYhXH6QkBjCdDRzVB3zZAr8trdCdNy3YHhbMYeDkzeVuwXegwT8XWx1vv2?cluster=devnet) · [2XrAACb…Ghdhyjym](https://solscan.io/tx/2XrAACbVC2wMwsddDiuVq39cHro3DxZzbf2X6SBv9bPA47Pq28ffmYs9Y1PtdpEquYe8hzGm9bubiJxWGhdhyjym?cluster=devnet) |
| **1% Unmatched Refund (#4)** | `$10` unmatched -> `trigger_refund` (`$0.10` fee, `99%` = `$9.90` returned, **`0` HLO**) | [24tv81i…wJHEJwHS](https://solscan.io/tx/24tv81i8jirN2jinmBDKboAyCkUpYZdg8HegA1yJ5XmAjLhxokQCUgC6ea93cgx2Jx1iZiDnirmRNMMNwJHEJwHS?cluster=devnet) · [3miZ3zy…dFp6dXy](https://solscan.io/tx/3miZ3zy5xwzjvCxyTpaFLBXfC49QoZDC19dr6xFwTRkD6xKJGjYcRbdXvip5aTdia5wKDVMWDR1iJC4dzdFp6dXy?cluster=devnet) |
| **Epoch #130 Settlement** | `F = $1.60` (excludes `$0.10` refund) -> **`16.00 HLO`** to missed calls + **`1.60 HLO`** to vault (`0 HLO` to winners) | [EXmZu1o…K81kJmpL](https://solscan.io/tx/EXmZu1ok9aZrnVPhGYK7YgjfK2qU6r1qc28Aw9W1kjoWV44WWXNA9ZYBo6aLajwm6pc1MtpoCmcfPpNK81kJmpL?cluster=devnet) |
| **90/10 Merkle `claim`** | Missed caller claims `16.00 HLO` gross -> **`14.40 HLO`** to wallet + **`1.60 HLO`** refining | [3LFLbH3…CWqKqPGo](https://solscan.io/tx/3LFLbH3UB5PU6LTQbdtrsgrYL8sBKwLLCjZHgVYwdY1nGVuiSDAnJHapnianvrc9eMATTcHmV2kCnRkdCWqKqPGo?cluster=devnet) |
| **No-Lock `stake`** | Stakes `5.00 HLO` to earn 24-hour buyback drips | [5u6SXx9…HoyJTgNm](https://solscan.io/tx/5u6SXx9PHCdQDTyAN6QQzYmgBDyBBvfZBLeou1JFrm8U8G5Taue684nKbyZeE75sUyroz3c88fae76zhHoyJTgNm?cluster=devnet) |
| **Decoupled Buyback Cron (`--sweep-now`)** | 10/90 split (`$0.17` treasury / `$1.53` buyback) -> Raydium CPMM (`30.43 HLO`) -> **`27.39 HLO` burned** + **`3.04 HLO`** to 24h staker drip | [25KtZSR…9x9rXwD](https://solscan.io/tx/25KtZSR5sHAmyJXHpoF5oVM4EJq78c3oVzCx5Lfbw7iJLTYYddDETffvnuQUzpUXTn1aiJdsoFytrpYVV9x9rXwD?cluster=devnet) · [p6MANyg…VEsENifD](https://solscan.io/tx/p6MANyg87HXqQh96FEX9oD1VhRWFnH7ztA5vVVhGuY7qB4jSD4nou3WNFGPhmL2pU2Jk94WKuu8p7ZHVEsENifD?cluster=devnet) · [3uVzgmi…dP6gpHsB](https://solscan.io/tx/3uVzgmiTnmxipXJTcv2DC3Z873iB66ZmqDSux9AuP8nT8CPZGADfB6rqZafFF77RQ6szWRCD17HhxZg3dP6gpHsB?cluster=devnet) |
| **User Raydium CPMM Swap** | `$5.00 Devnet-USDC -> +98.17 HLO` on flipped-vault pool (`~$0.05/HLO`, strict `minOut`) | [2NHpeZa…mLK5f7Lss](https://solscan.io/tx/2NHpeZaimCFTtdKjzXmXpMXUbtx5CXdqtCtk67jdCKx43WPNztVoow2pHwhzehrF6zY516Zpc3zyxr3mLK5f7Lss?cluster=devnet) |
| **Live Browser Matchup (#10) & Epoch #414** | `SOL below $70.55` (`$20` pot) settled at `$69.11` (`YES` wins `$19.60` + `0 HLO`; `$0.40` fee; missed caller mined `3.8977 HLO` + `0.3898 HLO` to vault) | [3GAGDDh…n3BseDvn](https://solscan.io/tx/3GAGDDhTmxe7DQ3PxDYuszLQpNnSWUVViquFumKddtuxwWD7XG2ZxCCqXjjwTfeK7PSbQ1dczmob5PY8n3BseDvn?cluster=devnet) · [2CGYeVM…nszzfxAU](https://solscan.io/tx/2CGYeVMmubtXd16aDuxz9ok4pCwcNAsY5xZsTd4answKZi99gxRcMy4NhW5WGSnVRhC5tm1Zmjxx8AednszzfxAU?cluster=devnet) · [5xsFgzm…EmWfFek](https://solscan.io/tx/5xsFgzmKALiD2xXDTWVRFJ43X5NPgPeTpZUQem4fnsgjYkYXdbymiKmvq8yEPmTwFt7KG1G5hirB39BtfEmWfFek?cluster=devnet) |

---

## Repository Layout & Local Verification

| Workspace | Purpose |
| --- | --- |
| `programs/bets/` | Anchor 0.32.1 non-custodial USDC prediction escrow (1-on-1 Matchup & Group Pool, Phoenix Price & Custom Referee modes, dispute/forfeit/refund state machine) |
| `programs/hlo/` | Anchor 0.32.1 HLO tokenomics program (5M-cap SPL mint, Model A Smooth epoch settlement, SHA-256 Merkle claims with 90/10 refining, 90% SPL burn / 10% 24h tail-drip buybacks, no-lock staking) |
| `calc/` | Pure TypeScript deterministic calculator (`@hlo/calc`): Model A Smooth bounds, missed-call weighting, vault pops, SHA-256 Merkle proofs |
| `ops/` | Continuous 10s prediction/epoch worker (`bet-worker.ts`) and standalone hourly buyback cron (`cron-buyback.ts`) |
| `app/` | React + Vite + Cloudflare Worker consumer web app, Solana Actions v2 Blinks, HTML5 Canvas PNG cards, and `/api/faucet` |

```bash
npm install
cargo test --workspace                                      # Rust unit tests for programs/hlo & programs/bets
npm run typecheck --workspaces --if-present                 # TypeScript checks across calc, ops, app
npm test                                                    # calc + ops (incl. localnet validator E2E) + app
npm run build:devnet -w app                                 # Devnet production bundle + chunkCheck
```

---

*HLO is an independent social prediction application and is not affiliated with Phoenix, Ellipsis Labs, Raydium, Jupiter, or Solflare. Token emissions, the vault, and buybacks are mechanical on-chain protocol rules with no promise of token price or yield.*
