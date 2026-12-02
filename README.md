# HLO on Solana

**Live Devnet Demo:** https://sol.hlotrade.xyz  
**Live R2 Rewards Feed:** https://sol.hlotrade.xyz/rewards/devnet/latest.json

HLO is an independent Solana perpetuals trading app built to route orders through **Phoenix Perps** and **Phoenix Flight** (builder codes, 5 bps), returning trading activity to users through an activity-gated 5,000,000-cap SPL token, a rolling vault that pops on Solana blockhashes, Merkle claims with 10% refining, and automated USDC fee buybacks (90% SPL burn / 10% tail-drip staking).

> **Hackathon Scope Disclosure (Solana Perps & Prediction Markets Hackathon, Dec 2–8, 2026)**
> - **Reused from prior HLO work:** The dark/light-card visual design language (`app/src/styles.css`), core per-minute emission and 90/10 claim-refining economic model concept, and Cloudflare R2 static checkpoint publishing pattern.
> - **Newly built natively for Solana during the hackathon (Dec 2–8):**
>   - `programs/hlo/` — Native Anchor 0.32.1 / SPL Token program (400 KB `.so`): 9-decimal 5M-cap SPL mint, upgrade-authority-bound `initialize`, strict monotonic `settle_checkpoint`, domain-separated SHA-256 Merkle `claim` (90% minted / 10% refining), `record_buyback` (90% SPL burn expanding supply room / 10% 24h tail-drip staking), and `stake` / `unstake` / `claim_staking_rewards` with zero-staker leakage guard.
>   - `calc/` — Solana port (`@hlo/calc` v0.2.0): 9-decimal SPL math, 6-decimal USDC fee units, canonical base58 pubkeys, SHA-256 blockhash vault pops (`1 in 60` active minutes), and domain-separated SHA-256 Merkle proofs cross-tested 1:1 with Rust.
>   - `ops/` — Unified Solana worker: per-invoke Phoenix Flight log parser verified against real Mainnet-Beta Flight transactions (including batched Market + Conditional orders), idempotent `(signature, ixIndex)` persistence, `getBlock` (`transactionDetails: "none"`) minute seed resolver, split-signer fee sweep (`builder` vs. `worker`), and Jupiter + direct Raydium CPMM `swap_base_input` buyback execution.
>   - `app/` — Zero-EVM / zero-`viem` Solana web app: Wallet Standard signing (Solflare / Phantom / Backpack), 115 live Phoenix Perps markets grouped by asset class (Crypto, Equities, Commodities, FX, Pre-IPO) with Phoenix CDN icons, 3-state Phoenix onboarding, lean `@solana/kit` browser client for `programs/hlo` (15 KB gzip-free, no `@coral-xyz/anchor` bundle) with idempotent ATA creation, Worker-proxied Jupiter + direct Raydium CPMM Swap popup, and Devnet end-to-end demo mode with a rate-limited 1-click Devnet test-USDC faucet.

---

## Judge Quickstart (Solflare / Phantom on Devnet — ~2 Minutes)

1. Switch **Solflare** (or Phantom / Backpack) to **Solana Devnet** (ensure a tiny amount of Devnet SOL for gas, e.g. from `https://faucet.solana.com`).
2. Open **https://sol.hlotrade.xyz** (note the **Devnet** badge in the top bar) and connect your wallet.
3. Click **Deposit** (or **Get Devnet USDC to trade**) -> click **Get 1,000 Devnet USDC** to mint test-USDC directly to your wallet in one click (rate-limited per wallet & IP).
4. Pick any of the 115 live Phoenix markets (Crypto, Equities, Commodities, FX, Pre-IPO) and place a **Market** or **Limit** order — your wallet signs a real Solana Devnet transaction priced off the live Phoenix book.
5. Wait ~60 seconds for the live Devnet worker to close the minute, publish the SHA-256 Merkle checkpoint to Cloudflare R2, and settle the root on-chain.
6. Open **Rewards** to see your client-verified Merkle proof, click **Claim** (90% HLO minted to your wallet + 10% refining), **Stake** HLO (no lock), and click **Buy HLO** / **Swap** to swap `Devnet-USDC <-> HLO` on the live **Raydium Devnet CPMM** pool.
7. Open **Explore** (per-minute fee tables + Solscan Devnet links), **Tokenomics** (live on-chain supply, burn, and stake stats), or **Bots** (runnable `@ellipsis-labs/rise` + Flight sample bot).

---

## Why the Live Demo Runs on Devnet (and Mainnet-Beta Flight Readiness)

Phoenix Perps (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`) and Phoenix Flight (`F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W`) are deployed **only on Solana Mainnet-Beta**. Running the public hackathon demo on **Solana Devnet** lets judges test every flow end-to-end with zero real funds:

- **Live Phoenix market data** (all 115 markets, candles, and prices) streams directly from Phoenix's read-only API.
- **Devnet execution mode** (`cluster === "devnet"`): orders execute a real signed Solana Devnet transaction (`app/src/phoenix/devnetTrade.ts`) transferring the 5 bps Devnet test-USDC fee to HLO's builder wallet alongside a structured SPL Memo; the worker verifies the actual on-chain SPL token transfer (`ops/src/flight-parser.ts::parseDevnetFillsFromTx`) before indexing fills, settling checkpoints, and running real Raydium Devnet CPMM buyback & burn.
- **Mainnet-Beta Flight mode** (`cluster === "mainnet-beta"`): kept 100% intact and selectable via `npm run build:solana -w app` (`app/src/config/mainnet.json`):
  - Flight order wrapping & native Phoenix USDC Deposit/Withdraw: `app/src/phoenix/trade.ts` + `app/src/phoenix/AccountProvider.tsx` (3-state onboarding via `build-register-ixs` / `send-register-ixs`, `SetComputeUnitLimit(450_000)`, no Post-Only in v1).
  - Mainnet Flight fill parser with per-invoke log scoping: `ops/src/flight-parser.ts::parseFlightFillsFromTx`, unit-tested against captured real Mainnet-Beta Flight transactions in `ops/test/fixtures/flight-mainnet-txs.json` (including batched `PlaceMarketOrder` + `PlacePositionConditionalOrder` transactions with zero double-counting).

---

## Repository Layout

| Workspace | Purpose |
| --- | --- |
| `programs/hlo/` | Anchor 0.32.1 Solana program (SPL mint, Merkle claims with 10% refining, 90% burn / 10% staking buyback, tail-drip staking) |
| `calc/` | Pure TypeScript deterministic rewards calculator (`@hlo/calc`): activity-gated emissions, rolling vault pops, SHA-256 Merkle trees |
| `ops/` | Unified Solana worker: Flight/Devnet indexer, `getBlock` seed resolver, checkpoint settler, R2 publisher, split-signer sweep & Jupiter/Raydium buyback |
| `app/` | React + Vite + Cloudflare Worker app: Wallet Standard, Phoenix Perps UI, lean `@solana/kit` program client, `/api/jup/*` secret proxy, `/api/faucet`, `/rewards/*` R2 proxy |

---

## Live Solana Devnet Addresses

| Component | Devnet Address | Solscan |
| --- | --- | --- |
| HLO Anchor Program | `DWLhbQ761JnKRogV9fuRfJ9uv5tPBWTPp1k1xiH57SZ6` | [Account](https://solscan.io/account/DWLhbQ761JnKRogV9fuRfJ9uv5tPBWTPp1k1xiH57SZ6?cluster=devnet) |
| HLO SPL Mint (9 dec, 5M cap) | `BAFW1pK9r7nqdTTKTjX9Y8L6wGVvALXwaqX5LPsAHVXK` | [Token](https://solscan.io/token/BAFW1pK9r7nqdTTKTjX9Y8L6wGVvALXwaqX5LPsAHVXK?cluster=devnet) |
| Devnet Test-USDC Mint (6 dec) | `BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf` | [Token](https://solscan.io/token/BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf?cluster=devnet) |
| Stake Vault PDA | `8hCiENiQuTXzenSyHTKr7mEpGTahvcPJoguvsvx3Uzfi` | [Account](https://solscan.io/account/8hCiENiQuTXzenSyHTKr7mEpGTahvcPJoguvsvx3Uzfi?cluster=devnet) |
| Reward Vault PDA | `Fn14aDtJLrvpqdCqa9ejCLaaUsUyYYf8M2oRkSj63fU9` | [Account](https://solscan.io/account/Fn14aDtJLrvpqdCqa9ejCLaaUsUyYYf8M2oRkSj63fU9?cluster=devnet) |
| Flight Builder Authority | `J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE` | [Account](https://solscan.io/account/J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE?cluster=devnet) |
| Raydium Devnet CPMM Program | `CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW` | [Account](https://solscan.io/account/CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW?cluster=devnet) |
| Raydium `HLO / Devnet-USDC` Pool | `5KnCqZz4W7qF5oKpgpAYyBdD73LX3iugQ9kF3YRvmy6X` | [Account](https://solscan.io/account/5KnCqZz4W7qF5oKpgpAYyBdD73LX3iugQ9kF3YRvmy6X?cluster=devnet) |

### Verified End-to-End Devnet Transaction Proofs

- **Program Deploy (`hlo.so`):** [5ZR9cM5…YQPfoEf](https://solscan.io/tx/5ZR9cM5Xo46bUWSXboETmLJ4ivbscW15e3uhFqLh7Lw6sRWuVSvzVAtd55hzuvJcN5P1n8vavapoz8WGRYQPfoEf?cluster=devnet)
- **`initialize` (10,000 HLO seed mint):** [44mbWS8…vxXyWo3M](https://solscan.io/tx/44mbWS8oemA7Ys43KhYG3TYvg4HnrebvzQbfb1Nr7PTXQPNpD8K1df1FtAFJAGA7SkEBnHrMYgMmUSLDvxXyWo3M?cluster=devnet)
- **Raydium CPMM Pool Seed (`10,000 HLO + 500 Devnet-USDC`):** [3B8rp2P…htV6gFwk](https://solscan.io/tx/3B8rp2Ppnp9gQ4sDwNLPTScoetbkWTng3mDZBgiofvADPMQeSq3zXRnj3M7YPhuJiVhWg8RG49pvHYiuhtV6gFwk?cluster=devnet)
- **Live `/api/faucet` Mint (`1,000 Devnet-USDC`):** [4NKAXvW…geWLTw2](https://solscan.io/tx/4NKAXvWcWqyyitKbL68UaP1WUSckUkCwbjgjPGuYJxrD79jV2Segxa9SDXMWYZGwBZ6ycMoJvYGJY581kgeWLTw2?cluster=devnet)
- **Signed Devnet Trades (`SOL Long` & `BTC Short`):** [2vzEwYu…LFBQFNXSd](https://solscan.io/tx/2vzEwYuuenGzEQTCwNNHfX1FKU4CDRQ6LyJyihDHCgFwAtUXzJvZuU6jAaoD4VseomjVjdPc8sXVDwLFBQFNXSd?cluster=devnet) · [2emY2UZ…qZCxS8FZG](https://solscan.io/tx/2emY2UZqEbtYWMRbfue4SUyWYpr9y2yducHEyixmwxAhBm7ytNSUTdbjAx3xuwHEyKJXobFKM3yj6fnqZCxS8FZG?cluster=devnet)
- **`settle_checkpoint` (minute #122 + R2 publish):** [2NEWcnZ…Ma4iSgUau](https://solscan.io/tx/2NEWcnZ64DH1myPHNi4frjJwJvHbXcf29qNkL3wzUHzHDC5gXbGYeKsZiC1cEA6aq1xrtqdvAUdo7HmMa4iSgUau?cluster=devnet)
- **Merkle `claim` (90% wallet / 10% refining):** [3Rg4Wyg…Tg5iGuwQ3](https://solscan.io/tx/3Rg4WygDWnzUFbtcKPAXcpBu3EpVdqRhrkFayiHciQwB5ifL9EnTXVvstoeR3FtZzQatEgLMAefWyDDTg5iGuwQ3?cluster=devnet)
- **No-Lock `stake`:** [4Nqgnqx…YGdRRDvtd](https://solscan.io/tx/4Nqgnqxn3PREAJDHWJAvw4hcQoU5cXEmD3cxcHezNwh56VmHqQeUkS4aABQPKak7SGtfjHqTsAffrEmYGdRRDvtd?cluster=devnet)
- **Swap Popup (`10 Devnet-USDC -> 195.60 HLO`):** [3H4t33t…3XftSC9w9](https://solscan.io/tx/3H4t33tHZPdhmnnwJx8hUZVW1VH99TQMpzuQuLnupf7KikdYw28PV4AACmnF9qvrVUTGaRWRerEybJb3XftSC9w9?cluster=devnet)
- **Automated Buyback & Burn (`--sweep-now` -> 90% SPL burned / 10% staker drip):**
  - 10/90 fee split: [3sTBs2C…D9ffksYZ](https://solscan.io/tx/3sTBs2CqFiBp3Gwh1MqPWnsawE1pWCC5zrqsLMqS1u2f8g2E7v3yyVuacnfQ19AZ5b1kQqHNWQQfmVGzD9ffksYZ?cluster=devnet)
  - Raydium CPMM buyback swap: [32rNun7…UBqiBnen](https://solscan.io/tx/32rNun7acttmY73ovmpnFgcYm2Uk1kHTaWFxcYNujfiyKSqMznhmteTAz2dnTsmy1zUC6U8gTKPs5CfpUBqiBnen?cluster=devnet)
  - `record_buyback` (`122.54 HLO` burned + `13.62 HLO` to stakers): [5Vx5WUE…jUn8wWS](https://solscan.io/tx/5Vx5WUEcwmLoPB9kYKBrcq5exy88kh8Y597GfxaFq7zHa5REkdx5T7XsR2DDf6uWfLc6sVcsar4ZtBhZgjUn8wWS?cluster=devnet)

---

## Local Verification Commands

```bash
npm install
cargo test --manifest-path programs/hlo/Cargo.toml   # Rust math & SHA-256 Merkle vector tests
npm run typecheck -w calc && npm run typecheck -w ops && npm run typecheck -w app
npm test                                              # calc + ops (incl. localnet validator loop) + app
npm run build:devnet -w app                           # Devnet bundle + chunkCheck
npm run build:solana -w app                           # Mainnet-Beta bundle + chunkCheck
```

---

*HLO is an independent trading application and is not affiliated with Phoenix, Ellipsis Labs, Raydium, Jupiter, or Solflare. Token emissions, the vault, and buybacks are mechanical protocol rules with no promise of token price or yield.*
