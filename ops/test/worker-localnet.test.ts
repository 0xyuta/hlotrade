import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hex32ToBytes, HLO, splitBuyback90_10, splitClaim90_10, type Addr } from "@hlo/calc";
import {
  AccountRole,
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { runBetWorkerTick } from "../src/bet-worker.js";
import {
  buildCreateBetIx,
  buildInitializeBetsIx,
  buildJoinBetIx,
  COMP_GTE,
  DEFAULT_BETS_PROGRAM_ID,
  findBetVaultPda,
  FORMAT_DUEL_1V1,
  FORMAT_GROUP_POT,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
} from "../src/bets-program.js";
import {
  betFilePath,
  BETS_INDEX_PATH,
  epochPath,
  LATEST_PATH,
  userFilePath,
  type BetPublicView,
  type BetsIndexFile,
  type LatestFile,
  type UserFile,
} from "../src/checkpoint-files.js";
import type { Config } from "../src/config.js";
import {
  buildClaimIx,
  buildCreateAtaIdempotentIx,
  buildInitializeIx,
  buildRecordBuybackIx,
  concatBytes,
  DEFAULT_HLO_PROGRAM_ID,
  DEFAULT_P_MIN_MICRO_USDC,
  fetchGlobalConfig,
  findAta,
  findMintPda,
  findRewardVaultPda,
  MAX_EPOCH_EMISSION,
  sendAndConfirmIxs,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  u32Le,
  u64Le,
} from "../src/hlo-program.js";
import { EpochPriceSampler, PhoenixMarkPriceBuffer } from "../src/price-oracle.js";
import { LocalPublisher } from "../src/publish.js";
import { makeSolanaSeedRpc, type SeedRpc } from "../src/seed.js";
import { Store } from "../src/store.js";
import { runSweepAndBuyback } from "../src/sweep.js";

const RPC_PORT = 18921;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const HLO_SO = path.resolve(new URL("../../target/deploy/hlo.so", import.meta.url).pathname);
const BETS_SO = path.resolve(new URL("../../target/deploy/bets.so", import.meta.url).pathname);
const USDC = 1_000_000n;
const enc = getAddressEncoder();

async function waitForRpc(rpc: ReturnType<typeof createSolanaRpc>, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await rpc.getSlot().send();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error("validator start timeout");
}

async function airdrop(rpc: ReturnType<typeof createSolanaRpc>, target: Address, sol: bigint) {
  const sig = await (
    rpc as unknown as {
      requestAirdrop(a: Address, l: ReturnType<typeof lamports>): { send(): Promise<string> };
    }
  )
    .requestAirdrop(target, lamports(sol * 1_000_000_000n))
    .send();
  for (let i = 0; i < 60; i++) {
    const st = await rpc.getSignatureStatuses([sig as never]).send();
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("airdrop timeout");
}

async function sendWithExtraSigners(
  rpc: ReturnType<typeof createSolanaRpc>,
  feePayer: KeyPairSigner,
  instructions: Instruction[],
  extraSigners: KeyPairSigner[] = [],
): Promise<string> {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  let msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  );
  if (extraSigners.length > 0) msg = addSignersToTransactionMessage(extraSigners, msg);
  const signed = await signTransactionMessageWithSigners(msg);
  const wire = getBase64EncodedWireTransaction(signed);
  const sig = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 60; i++) {
    const st = await rpc.getSignatureStatuses([sig], { searchTransactionHistory: true }).send();
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
      if (s.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(s.err)}`);
      return sig;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`tx timeout ${sig}`);
}

async function tokenBalance(rpc: ReturnType<typeof createSolanaRpc>, ata: Address): Promise<bigint> {
  try {
    const res = await rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send();
    return BigInt(res.value.amount);
  } catch {
    return 0n;
  }
}

async function chainNow(rpc: ReturnType<typeof createSolanaRpc>): Promise<number> {
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const bt = await rpc.getBlockTime(slot).send();
  return bt !== null ? Number(bt) : Math.floor(Date.now() / 1000);
}

describe("Full localnet Day 2 E2E: bet settlement -> quiet/active epochs -> loser-only Merkle claim -> decoupled buyback/burn", () => {
  it("runs complete bet-worker and cron-buyback lifecycle end-to-end on solana-test-validator", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "hlo-bets-worker-e2e-"));
    const ledgerDir = path.join(tmp, "ledger");
    const stateDir = path.join(tmp, "state");
    const pubDir = path.join(tmp, "published");
    const deployer = await generateKeyPairSigner();

    let validator: ChildProcess | null = null;
    try {
      validator = spawn(
        "solana-test-validator",
        [
          "--reset",
          "--quiet",
          "--ledger",
          ledgerDir,
          "--rpc-port",
          String(RPC_PORT),
          "--faucet-port",
          String(RPC_PORT + 100),
          "--upgradeable-program",
          DEFAULT_HLO_PROGRAM_ID,
          HLO_SO,
          deployer.address,
          "--upgradeable-program",
          DEFAULT_BETS_PROGRAM_ID,
          BETS_SO,
          deployer.address,
        ],
        { stdio: "ignore" },
      );

      const rpc = createSolanaRpc(RPC_URL);
      await waitForRpc(rpc);

      const [worker, builder, treasury, usdcMintKp, alice, bob, carol] = await Promise.all(
        Array.from({ length: 7 }, () => generateKeyPairSigner()),
      );
      await Promise.all(
        [deployer, worker, builder, treasury, alice, bob, carol].map((kp) => airdrop(rpc, kp.address, 4n)),
      );

      // 1. Create 6-decimal test USDC mint and fund Alice, Bob, Carol
      const mintRent = await rpc.getMinimumBalanceForRentExemption(82n).send();
      await sendWithExtraSigners(
        rpc,
        deployer,
        [
          {
            programAddress: SYSTEM_PROGRAM_ID,
            accounts: [
              { address: deployer.address, role: AccountRole.WRITABLE_SIGNER },
              { address: usdcMintKp.address, role: AccountRole.WRITABLE_SIGNER },
            ],
            data: concatBytes(u32Le(0), u64Le(mintRent), u64Le(82n), new Uint8Array(enc.encode(TOKEN_PROGRAM_ID))),
          },
          {
            programAddress: TOKEN_PROGRAM_ID,
            accounts: [{ address: usdcMintKp.address, role: AccountRole.WRITABLE }],
            data: concatBytes(
              new Uint8Array([20, 6]),
              new Uint8Array(enc.encode(deployer.address)),
              new Uint8Array([0]),
            ),
          },
        ],
        [usdcMintKp],
      );
      const usdcMint = usdcMintKp.address;

      for (const u of [alice, bob, carol]) {
        const ata = await findAta(u.address, usdcMint);
        await sendAndConfirmIxs(rpc, deployer, [
          buildCreateAtaIdempotentIx(deployer.address, u.address, usdcMint, ata),
          {
            programAddress: TOKEN_PROGRAM_ID,
            accounts: [
              { address: usdcMint, role: AccountRole.WRITABLE },
              { address: ata, role: AccountRole.WRITABLE },
              { address: deployer.address, role: AccountRole.READONLY_SIGNER },
            ],
            data: concatBytes(new Uint8Array([7]), u64Le(100n * USDC)),
          },
        ]);
      }

      // 2. Initialize programs/hlo (Epoch 0 already completed: launch = now - 63, epoch_seconds = 60)
      //    and programs/bets (settler = worker, fee_recipient = builder)
      const now0 = await chainNow(rpc);
      const epochSeconds = 60;
      const epochLaunchTime = now0 - 63;

      await sendAndConfirmIxs(rpc, deployer, [
        await buildInitializeIx({
          authority: deployer.address,
          poster: worker.address,
          treasury: treasury.address,
          epochLaunchTime: BigInt(epochLaunchTime),
          epochSeconds: BigInt(epochSeconds),
          eMax: MAX_EPOCH_EMISSION,
          pMinMicroUsdc: DEFAULT_P_MIN_MICRO_USDC,
        }),
        await buildInitializeBetsIx({
          authority: deployer.address,
          settler: worker.address,
          feeRecipient: builder.address,
          usdcMint,
          minStakeUsdc: 1n * USDC,
        }),
      ]);

      const cfg: Config = {
        cluster: "localnet",
        rpcUrl: RPC_URL,
        wsUrl: `ws://127.0.0.1:${RPC_PORT + 1}`,
        programId: DEFAULT_HLO_PROGRAM_ID,
        betsProgramId: DEFAULT_BETS_PROGRAM_ID,
        usdcMint,
        phoenixApiUrl: "https://perp-api.phoenix.trade",
        builderAuthority: builder.address,
        treasuryAddress: treasury.address,
        workerKeypairPath: "/unused",
        stateDir,
        publish: { kind: "local", dir: pubDir },
        slippageBps: 100,
        sweepMinMicroUsdc: 5_000_000n,
        minBuyMicroUsdc: 100_000n,
        pollIntervalMs: 10_000,
        priceSampleIntervalMs: 60_000,
        maxCatchupEpochsPerTick: 8,
        sweepIntervalMs: 3_600_000,
        priorityMicroLamports: 0n,
        alertEnv: {},
      };

      const store = new Store(stateDir);
      const publisher = new LocalPublisher(pubDir);
      const priceSampler = new EpochPriceSampler(store);
      priceSampler.recordSample(now0, 50_000n); // $0.05 initial pool spot price

      // Track getBlock calls to prove quiet Epoch 0 makes ZERO getBlock calls (Critical Catch #2!)
      const rawSeedRpc = makeSolanaSeedRpc(rpc as never);
      let getBlockCalls = 0;
      const instrumentedSeedRpc: SeedRpc = {
        getSlot: () => rawSeedRpc.getSlot(),
        getBlockTime: rawSeedRpc.getBlockTime ? (s) => rawSeedRpc.getBlockTime!(s) : undefined,
        getBlocksWithLimit: (s, l) => rawSeedRpc.getBlocksWithLimit(s, l),
        getBlockMeta: async (slot) => {
          getBlockCalls++;
          return rawSeedRpc.getBlockMeta(slot);
        },
      };

      const priceFeed = new PhoenixMarkPriceBuffer({
        fetcher: async () => new Map([["SOL", { tsSec: await chainNow(rpc), price1e6: 155n * USDC }]]),
      });

      // 3. Tick 1: Quiet 0-fee Epoch 0 settles with ZERO getBlock calls!
      const tick1 = await runBetWorkerTick({
        cfg,
        rpc,
        seedRpc: instrumentedSeedRpc,
        workerSigner: worker,
        priceFeed,
        priceSampler,
        store,
        publisher,
        dryRun: false,
      });
      expect(tick1.epochsSettled).toEqual([0]);
      expect(getBlockCalls).toBe(0);
      expect(existsSync(path.join(pubDir, epochPath(0)))).toBe(true);
      expect(existsSync(path.join(pubDir, LATEST_PATH))).toBe(true);
      expect(existsSync(path.join(pubDir, BETS_INDEX_PATH))).toBe(true);

      // 4. Create Bet #1 (Mode A 1v1 Duel: Alice $10 YES vs Bob $10 NO, SOL >= $150)
      //    and Bet #2 (One-sided GroupPot: Carol $5 YES, 0 NO -> triggers 1% refund, 0 HLO!)
      const nowBet = await chainNow(rpc);
      await sendAndConfirmIxs(rpc, alice, [
        await buildCreateBetIx({
          creator: alice.address,
          usdcMint,
          nextBetId: 1n,
          format: FORMAT_DUEL_1V1,
          mode: MODE_PHOENIX_PRICE,
          creatorSide: SIDE_YES,
          stake: 10n * USDC,
          title: "SOL >= $150 duel",
          marketSymbol: "SOL-PERP",
          targetPrice1e6: 150n * USDC,
          comparator: COMP_GTE,
          lockTime: BigInt(nowBet + 6),
          expiryTime: BigInt(nowBet + 7),
        }),
      ]);
      await sendAndConfirmIxs(rpc, bob, [
        await buildJoinBetIx({
          user: bob.address,
          usdcMint,
          betId: 1n,
          side: SIDE_NO,
          amount: 10n * USDC,
        }),
      ]);
      await sendAndConfirmIxs(rpc, carol, [
        await buildCreateBetIx({
          creator: carol.address,
          usdcMint,
          nextBetId: 2n,
          format: FORMAT_GROUP_POT,
          mode: MODE_PHOENIX_PRICE,
          creatorSide: SIDE_YES,
          stake: 5n * USDC,
          title: "Unmatched refund test",
          marketSymbol: "BTC-PERP",
          targetPrice1e6: 200_000n * USDC,
          comparator: COMP_GTE,
          lockTime: BigInt(nowBet + 6),
          expiryTime: BigInt(nowBet + 9),
        }),
      ]);

      // Wait until Bet #1 expiry & Bet #2 lockTime pass
      while ((await chainNow(rpc)) < nowBet + 8) {
        await new Promise((r) => setTimeout(r, 400));
      }

      // 5. Tick 2: Worker auto-settles Mode A Bet #1, auto-refunds Bet #2, auto-cranks payouts to Alice & Carol!
      const aliceUsdcAta = await findAta(alice.address, usdcMint);
      const carolUsdcAta = await findAta(carol.address, usdcMint);
      const builderUsdcAta = await findAta(builder.address, usdcMint);
      const aliceBefore = await tokenBalance(rpc, aliceUsdcAta);
      const carolBefore = await tokenBalance(rpc, carolUsdcAta);

      const tick2 = await runBetWorkerTick({
        cfg,
        rpc,
        seedRpc: instrumentedSeedRpc,
        workerSigner: worker,
        priceFeed,
        priceSampler,
        store,
        publisher,
        dryRun: false,
      });
      expect(tick2.priceBetsSettled).toBe(1);
      expect(tick2.refundsTriggered).toBe(1);
      expect(tick2.payoutsClaimed).toBe(2);
      expect((await tokenBalance(rpc, aliceUsdcAta)) - aliceBefore).toBe(19_600_000n); // 98% of $20
      expect((await tokenBalance(rpc, carolUsdcAta)) - carolBefore).toBe(4_950_000n); // 99% of $5
      expect(await tokenBalance(rpc, await findBetVaultPda(1n))).toBe(0n);
      expect(await tokenBalance(rpc, await findBetVaultPda(2n))).toBe(0n);

      // Builder holds exact $0.45 ($0.40 settled fee + $0.05 refund fee); ZERO instant buyback!
      expect(await tokenBalance(rpc, builderUsdcAta)).toBe(450_000n);

      // Published R2 bet feed reflects both bets cleanly
      const betsIdx = JSON.parse(readFileSync(path.join(pubDir, BETS_INDEX_PATH), "utf8")) as BetsIndexFile;
      expect(betsIdx.count).toBe(2);
      const bet1View = JSON.parse(readFileSync(path.join(pubDir, betFilePath(1n)), "utf8")) as BetPublicView;
      expect(bet1View.status).toBe("settled");
      expect(bet1View.winningSide).toBe("yes");
      expect(bet1View.losersEarnHlo).toBe(true);
      const bet2View = JSON.parse(readFileSync(path.join(pubDir, betFilePath(2n)), "utf8")) as BetPublicView;
      expect(bet2View.status).toBe("refunded");
      expect(bet2View.losersEarnHlo).toBe(false);

      // 6. Wait for Epoch 1 to complete (`epochLaunchTime + 2 * 60 + 2`), then run Tick 3!
      const epoch1End = epochLaunchTime + 2 * epochSeconds + 2;
      while ((await chainNow(rpc)) < epoch1End) {
        await new Promise((r) => setTimeout(r, 500));
      }

      const tick3 = await runBetWorkerTick({
        cfg,
        rpc,
        seedRpc: instrumentedSeedRpc,
        workerSigner: worker,
        priceFeed,
        priceSampler,
        store,
        publisher,
        dryRun: false,
      });
      expect(tick3.epochsSettled).toEqual([1]);
      expect(getBlockCalls).toBeGreaterThanOrEqual(1); // active epoch resolved real Solana blockhash!

      const latest = JSON.parse(readFileSync(path.join(pubDir, LATEST_PATH), "utf8")) as LatestFile;
      expect(latest.epoch).toBe(1);
      // Only Bet #1's $0.40 fee counted (Bet #2's $0.05 refund fee strictly excluded!)
      // At $0.05: E = 0.50 * 0.40 / 0.05 = 4.0 HLO, Vault_Add = 0.4 HLO; localnet odds=1 pops 90% of 0.4 = 0.36 HLO!
      expect(BigInt(latest.epochFeesMicroUsdc)).toBe(400_000n);
      expect(BigInt(latest.eBound)).toBe(4n * HLO);
      expect(BigInt(latest.vaultBound)).toBe(400_000_000n);
      expect(latest.settledBetCount).toBe(1);
      expect(latest.refundedBetCount).toBe(1);

      // Loser Bob gets exact 4.36 HLO; winner Alice and refunded Carol get strictly 0!
      const bobFile = JSON.parse(readFileSync(path.join(pubDir, userFilePath(bob.address as Addr)), "utf8")) as UserFile;
      const bobEntry = bobFile.users[bob.address];
      expect(bobEntry).toBeDefined();
      expect(BigInt(bobEntry.entitlement)).toBe(4_360_000_000n);

      const aliceFilePath = path.join(pubDir, userFilePath(alice.address as Addr));
      if (existsSync(aliceFilePath)) {
        const af = JSON.parse(readFileSync(aliceFilePath, "utf8")) as UserFile;
        expect(af.users[alice.address]).toBeUndefined();
      }
      const carolFilePath = path.join(pubDir, userFilePath(carol.address as Addr));
      if (existsSync(carolFilePath)) {
        const cf = JSON.parse(readFileSync(carolFilePath, "utf8")) as UserFile;
        expect(cf.users[carol.address]).toBeUndefined();
      }

      // 7. Bob claims on-chain with the published SHA-256 Merkle proof (90% wallet / 10% refining)!
      await sendAndConfirmIxs(rpc, bob, [
        await buildClaimIx({
          user: bob.address,
          entitlement: BigInt(bobEntry.entitlement),
          proof: bobEntry.proof.map(hex32ToBytes),
        }),
      ]);
      const hloMint = await findMintPda();
      const bobHloAta = await findAta(bob.address, hloMint);
      const expectedSplit = splitClaim90_10(BigInt(bobEntry.entitlement));
      expect(await tokenBalance(rpc, bobHloAta)).toBe(expectedSplit.paid);

      let hloCfg = await fetchGlobalConfig(rpc);
      expect(hloCfg.totalPaid).toBe(expectedSplit.paid);
      expect(hloCfg.totalRefined).toBe(expectedSplit.refined);

      // 8. Decoupled hourly buyback sweep:
      //    (a) Verify threshold guard when sweepNow=false ($0.45 < $5.00 -> sweeps 0!),
      //    (b) Execute REAL on-chain 10%/90% SPL USDC split from builder -> treasury ($0.045) & worker ($0.405),
      //    (c) Execute REAL on-chain record_buyback (90% permanent SPL burn / 10% 24h staker drip)!
      const skippedSweep = await runSweepAndBuyback({
        cfg: { ...cfg, minBuyMicroUsdc: 10_000_000n },
        rpc,
        workerSigner: worker,
        builderSigner: builder,
        sweepNow: false,
        dryRun: false,
      });
      expect(skippedSweep.adminUsdcSent).toBe(0n);
      expect(skippedSweep.buybackUsdcRouted).toBe(0n);

      const splitSweep = await runSweepAndBuyback({
        cfg: { ...cfg, sweepMinMicroUsdc: 100_000n, minBuyMicroUsdc: 10_000_000n },
        rpc,
        workerSigner: worker,
        builderSigner: builder,
        sweepNow: false,
        dryRun: false,
      });
      expect(splitSweep.adminUsdcSent).toBe(45_000n);
      expect(splitSweep.buybackUsdcRouted).toBe(405_000n);
      expect(await tokenBalance(rpc, builderUsdcAta)).toBe(0n);
      expect(await tokenBalance(rpc, await findAta(treasury.address, usdcMint))).toBe(45_000n);
      expect(await tokenBalance(rpc, await findAta(worker.address, usdcMint))).toBe(405_000n);

      // Execute live on-chain record_buyback (90% permanent SPL burn / 10% 24h staker drip) from treasury reserve
      const buybackHlo = 100n * HLO;
      const expectedBurn = splitBuyback90_10(buybackHlo);
      await sendAndConfirmIxs(rpc, treasury, [
        await buildRecordBuybackIx({ payer: treasury.address, amount: buybackHlo }),
      ]);
      hloCfg = await fetchGlobalConfig(rpc);
      expect(hloCfg.totalBurned).toBe(expectedBurn.burned);
      expect(hloCfg.undrippedRewards).toBe(expectedBurn.toStakers);
      expect(await tokenBalance(rpc, await findRewardVaultPda())).toBe(expectedBurn.toStakers);
    } finally {
      if (validator) {
        validator.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 500));
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 150_000);
});
