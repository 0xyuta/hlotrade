import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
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
import {
  buildTree,
  hex32ToBytes,
  HLO,
  MAX_SUPPLY,
  POOL_RESERVE,
  splitBuyback90_10,
  splitClaim90_10,
  type Addr,
} from "../../../calc/src/index.js";
import {
  buildClaimIx,
  buildClaimStakingRewardsIx,
  buildInitializeIx,
  buildRecordBuybackIx,
  buildSetPausedIx,
  buildSetPosterIx,
  buildSettleEpochCheckpointIx,
  buildStakeIx,
  buildUnstakeIx,
  decodeGlobalConfig,
  DEFAULT_P_MIN_MICRO_USDC,
  findAta,
  findConfigPda,
  findMintPda,
  findRewardVaultPda,
  findStakeVaultPda,
  HLO_PROGRAM_ID,
  MAX_EPOCH_EMISSION,
} from "./hlo-client.js";

const RPC_PORT = 18899;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const SO_PATH = path.resolve("target/deploy/hlo.so");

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
  throw new Error("solana-test-validator did not start in time");
}

async function airdropAndConfirm(
  rpc: ReturnType<typeof createSolanaRpc>,
  target: Address,
  solAmount: bigint,
) {
  const sig = await rpc.requestAirdrop(target, lamports(solAmount * 1_000_000_000n)).send();
  for (let i = 0; i < 60; i++) {
    const st = await rpc.getSignatureStatuses([sig]).send();
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
      if (s.err) throw new Error(`airdrop failed: ${JSON.stringify(s.err)}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("airdrop confirmation timed out");
}

async function sendIxs(
  rpc: ReturnType<typeof createSolanaRpc>,
  feePayer: KeyPairSigner,
  instructions: Instruction[],
): Promise<string> {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "processed" }).send();
  const msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const wire = getBase64EncodedWireTransaction(signed);
  const sig = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "processed" }).send();
  for (let i = 0; i < 60; i++) {
    const st = await rpc.getSignatureStatuses([sig], { searchTransactionHistory: true }).send();
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
      if (s.err) throw new Error(`tx failed: ${JSON.stringify(s.err)}`);
      return sig;
    }
    if (i > 0 && i % 10 === 0) {
      try {
        await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true }).send();
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const sim = await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true }).send();
  throw new Error(
    `tx confirmation timed out: ${sig}, sim=${JSON.stringify(sim.value.err)}, logs=${JSON.stringify(sim.value.logs)}`,
  );
}

async function expectTxFail(
  rpc: ReturnType<typeof createSolanaRpc>,
  feePayer: KeyPairSigner,
  instructions: Instruction[],
  label: string,
) {
  let failed = false;
  try {
    await sendIxs(rpc, feePayer, instructions);
  } catch {
    failed = true;
  }
  assert.equal(failed, true, `expected tx to fail: ${label}`);
}

async function tokenBalance(rpc: ReturnType<typeof createSolanaRpc>, ata: Address): Promise<bigint> {
  const res = await rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send();
  return BigInt(res.value.amount);
}

async function mintSupply(rpc: ReturnType<typeof createSolanaRpc>, mint: Address): Promise<bigint> {
  const res = await rpc.getTokenSupply(mint, { commitment: "confirmed" }).send();
  return BigInt(res.value.amount);
}

async function readConfig(rpc: ReturnType<typeof createSolanaRpc>) {
  const pda = await findConfigPda();
  const info = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  assert.ok(info.value, "config account missing");
  return decodeGlobalConfig(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
}

test("HLO Model A Smooth epoch program end-to-end on localnet", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "hlo-sol-test-"));
  const ledgerDir = path.join(tmpDir, "ledger");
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
        HLO_PROGRAM_ID,
        SO_PATH,
        deployer.address,
      ],
      { stdio: "ignore" },
    );

    const rpc = createSolanaRpc(RPC_URL);
    await waitForRpc(rpc);

    const [poster, treasury, alice, bob, attacker, newPoster] = await Promise.all([
      generateKeyPairSigner(),
      generateKeyPairSigner(),
      generateKeyPairSigner(),
      generateKeyPairSigner(),
      generateKeyPairSigner(),
      generateKeyPairSigner(),
    ]);

    await Promise.all([
      airdropAndConfirm(rpc, deployer.address, 5n),
      airdropAndConfirm(rpc, poster.address, 2n),
      airdropAndConfirm(rpc, treasury.address, 2n),
      airdropAndConfirm(rpc, alice.address, 2n),
      airdropAndConfirm(rpc, bob.address, 2n),
      airdropAndConfirm(rpc, attacker.address, 2n),
      airdropAndConfirm(rpc, newPoster.address, 2n),
    ]);

    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    // 5 completed 60-second epochs (0, 1, 2, 3, 4); epoch 5 is in the future
    const epochSeconds = 60n;
    const epochLaunchTime = nowSec - 310n;

    // 1. Front-run protection: attacker cannot call initialize
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildInitializeIx({
          authority: attacker.address,
          poster: poster.address,
          treasury: treasury.address,
          epochLaunchTime,
          epochSeconds,
        }),
      ],
      "attacker initialize must fail",
    );

    // Real upgrade authority initializes cleanly
    await sendIxs(rpc, deployer, [
      await buildInitializeIx({
        authority: deployer.address,
        poster: poster.address,
        treasury: treasury.address,
        epochLaunchTime,
        epochSeconds,
        eMax: MAX_EPOCH_EMISSION,
        pMinMicroUsdc: DEFAULT_P_MIN_MICRO_USDC,
      }),
    ]);

    const hloMint = await findMintPda();
    const treasuryAta = await findAta(treasury.address, hloMint);
    assert.equal(await tokenBalance(rpc, treasuryAta), POOL_RESERVE);
    assert.equal(await mintSupply(rpc, hloMint), POOL_RESERVE);

    let cfg = await readConfig(rpc);
    assert.equal(cfg.epochSeconds, epochSeconds);
    assert.equal(cfg.eMax, MAX_EPOCH_EMISSION);
    assert.equal(cfg.pMinMicroUsdc, DEFAULT_P_MIN_MICRO_USDC);
    assert.equal(cfg.hasSettled, false);
    assert.equal(cfg.cumulativeEmissionCap, 0n);

    // 2. Strict Epoch 0 sequence: cannot start at through_epoch == 1
    const dummyRoot = new Uint8Array(32).fill(1);
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 1n,
          refSlot: 10n,
          root: dummyRoot,
          totalEntitled: 0n,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "first settlement must be through_epoch == 0",
    );

    // Non-poster cannot settle
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildSettleEpochCheckpointIx({
          poster: attacker.address,
          throughEpoch: 0n,
          refSlot: 10n,
          root: dummyRoot,
          totalEntitled: 0n,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "non-poster settle must fail",
    );

    // 0-fee Epoch 0 must strictly reject any positive entitlement (OverSchedule)
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 0n,
          refSlot: 10n,
          root: dummyRoot,
          totalEntitled: 1n,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "0-fee epoch cannot mint > 0 HLO",
    );

    // Valid quiet Epoch 0 settlement (0 fees -> 0 minted)
    await sendIxs(rpc, poster, [
      await buildSettleEpochCheckpointIx({
        poster: poster.address,
        throughEpoch: 0n,
        refSlot: 10n,
        root: dummyRoot,
        totalEntitled: 0n,
        epochFeesMicroUsdc: 0n,
        epochPriceMicroUsdc: 50_000n,
      }),
    ]);

    cfg = await readConfig(rpc);
    assert.equal(cfg.hasSettled, true);
    assert.equal(cfg.latestEpoch, 0n);
    assert.equal(cfg.cumulativeEmissionCap, 0n);

    // 3. Epoch 1: $1.00 fees at flash-dump price $0.001 -> clamped to P_min ($0.05) -> 10 HLO losers + 1 HLO vault = 11 HLO
    const aliceEnt1 = 8n * HLO;
    const bobEnt1 = 3n * HLO; // includes 1 HLO vault pop
    const totalEnt1 = aliceEnt1 + bobEnt1; // exact 11 HLO bound!
    const tree1 = buildTree(
      new Map<Addr, bigint>([
        [alice.address as Addr, aliceEnt1],
        [bob.address as Addr, bobEnt1],
      ]),
    );

    // Skipping Epoch 1 to Epoch 2 must fail
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 2n,
          refSlot: 20n,
          root: hex32ToBytes(tree1.root),
          totalEntitled: totalEnt1,
          epochFeesMicroUsdc: 1_000_000n,
          epochPriceMicroUsdc: 1_000n,
        }),
      ],
      "skipping epoch 1 must fail",
    );

    // Exceeding Model A Smooth bound (even by 1 atomic unit at flash-dump price) must fail
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 1n,
          refSlot: 20n,
          root: hex32ToBytes(tree1.root),
          totalEntitled: totalEnt1 + 1n,
          epochFeesMicroUsdc: 1_000_000n,
          epochPriceMicroUsdc: 1_000n, // $0.001 flash-dump clamped to $0.05 P_min
        }),
      ],
      "exceeding Model A Smooth P_min clamped bound must fail",
    );

    // Exact bound succeeds
    await sendIxs(rpc, poster, [
      await buildSettleEpochCheckpointIx({
        poster: poster.address,
        throughEpoch: 1n,
        refSlot: 20n,
        root: hex32ToBytes(tree1.root),
        totalEntitled: totalEnt1,
        epochFeesMicroUsdc: 1_000_000n,
        epochPriceMicroUsdc: 1_000n,
      }),
    ]);

    cfg = await readConfig(rpc);
    assert.equal(cfg.latestEpoch, 1n);
    assert.equal(cfg.cumulativeEmissionCap, 11n * HLO);
    assert.equal(cfg.latestTotalEntitled, 11n * HLO);

    // Re-settling Epoch 1 must fail
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 1n,
          refSlot: 21n,
          root: hex32ToBytes(tree1.root),
          totalEntitled: totalEnt1,
          epochFeesMicroUsdc: 1_000_000n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "re-settling epoch 1 must fail",
    );

    // 4. Alice claims with domain-separated SHA-256 Merkle proof (90% paid, 10% refined)
    const aliceEntry1 = tree1.proofs.get(alice.address as Addr)!;
    const aliceProof1 = aliceEntry1.proof.map(hex32ToBytes);

    await expectTxFail(
      rpc,
      alice,
      [
        await buildClaimIx({
          user: alice.address,
          entitlement: aliceEntry1.entitlement + 1n,
          proof: aliceProof1,
        }),
      ],
      "tampered claim entitlement must fail",
    );

    await sendIxs(rpc, alice, [
      await buildClaimIx({
        user: alice.address,
        entitlement: aliceEntry1.entitlement,
        proof: aliceProof1,
      }),
    ]);

    const aliceSplit = splitClaim90_10(aliceEnt1);
    const aliceAta = await findAta(alice.address, hloMint);
    assert.equal(await tokenBalance(rpc, aliceAta), aliceSplit.paid);

    cfg = await readConfig(rpc);
    assert.equal(cfg.totalRefined, aliceSplit.refined);
    assert.equal(cfg.totalPaid, aliceSplit.paid);
    assert.equal(await mintSupply(rpc, hloMint), POOL_RESERVE + aliceSplit.paid);

    // Double claim rejected
    await expectTxFail(
      rpc,
      alice,
      [
        await buildClaimIx({
          user: alice.address,
          entitlement: aliceEntry1.entitlement,
          proof: aliceProof1,
        }),
      ],
      "double claim must fail",
    );

    // 5. Epoch 2: viral epoch ($500 fees at $0.05 -> unclamped 5,000 HLO) strictly caps at E_max=62.5 + 6.25 vault = 68.75 HLO
    // Also carries forward Alice's 10% refining (0.8 HLO) to Bob!
    const viralBound = 68_750_000_000n;
    const bobEnt2 = bobEnt1 + viralBound + aliceSplit.refined;
    const totalEnt2 = aliceEnt1 + bobEnt2; // == 11 + 68.75 + 0.8 = cumulativeCap(79.75) + totalRefined(0.8)
    const tree2 = buildTree(
      new Map<Addr, bigint>([
        [alice.address as Addr, aliceEnt1],
        [bob.address as Addr, bobEnt2],
      ]),
    );

    // Even +1 above E_max + vault_bound + total_refined must fail
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 2n,
          refSlot: 30n,
          root: hex32ToBytes(tree2.root),
          totalEntitled: totalEnt2 + 1n,
          epochFeesMicroUsdc: 500_000_000n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "exceeding E_max viral cap must fail",
    );

    await sendIxs(rpc, poster, [
      await buildSettleEpochCheckpointIx({
        poster: poster.address,
        throughEpoch: 2n,
        refSlot: 30n,
        root: hex32ToBytes(tree2.root),
        totalEntitled: totalEnt2,
        epochFeesMicroUsdc: 500_000_000n,
        epochPriceMicroUsdc: 50_000n,
      }),
    ]);

    cfg = await readConfig(rpc);
    assert.equal(cfg.latestEpoch, 2n);
    assert.equal(cfg.cumulativeEmissionCap, 11n * HLO + viralBound);

    // Bob claims
    const bobEntry2 = tree2.proofs.get(bob.address as Addr)!;
    await sendIxs(rpc, bob, [
      await buildClaimIx({
        user: bob.address,
        entitlement: bobEntry2.entitlement,
        proof: bobEntry2.proof.map(hex32ToBytes),
      }),
    ]);
    const bobSplit = splitClaim90_10(bobEnt2);
    const bobAta = await findAta(bob.address, hloMint);
    assert.equal(await tokenBalance(rpc, bobAta), bobSplit.paid);
    assert.equal(await mintSupply(rpc, hloMint), POOL_RESERVE + aliceSplit.paid + bobSplit.paid);
    assert.ok((await mintSupply(rpc, hloMint)) <= MAX_SUPPLY);

    // 6. Bucket 1 buyback: record_buyback with 0 stakers -> 90% burned, 10% held safely in undripped_rewards
    const buybackAmt = 1_000n * HLO;
    const { burned, toStakers } = splitBuyback90_10(buybackAmt);
    const supplyBeforeBurn = await mintSupply(rpc, hloMint);

    await sendIxs(rpc, treasury, [
      await buildRecordBuybackIx({
        payer: treasury.address,
        amount: buybackAmt,
      }),
    ]);

    cfg = await readConfig(rpc);
    assert.equal(cfg.totalBurned, burned);
    assert.equal(cfg.undrippedRewards, toStakers);
    assert.equal(cfg.rewardBalance, toStakers);
    assert.equal(cfg.accPerShare, 0n); // total_staked == 0 guard!
    assert.equal(await mintSupply(rpc, hloMint), supplyBeforeBurn - burned);
    assert.equal(await tokenBalance(rpc, await findRewardVaultPda()), toStakers);

    // Alice stakes half her HLO; undripped_rewards remains intact (zero retroactive capture)
    const stakeAmt = aliceSplit.paid / 2n;
    await sendIxs(rpc, alice, [await buildStakeIx({ user: alice.address, amount: stakeAmt })]);
    cfg = await readConfig(rpc);
    assert.equal(cfg.totalStaked, stakeAmt);
    assert.equal(cfg.undrippedRewards, toStakers);
    assert.equal(await tokenBalance(rpc, await findStakeVaultPda()), stakeAmt);

    // Wait 2.5s so validator clock advances and tail-drip releases rewards to Alice
    await new Promise((r) => setTimeout(r, 2500));
    const aliceBeforeReward = await tokenBalance(rpc, aliceAta);
    await sendIxs(rpc, alice, [await buildClaimStakingRewardsIx({ user: alice.address })]);
    const aliceAfterReward = await tokenBalance(rpc, aliceAta);
    assert.ok(aliceAfterReward > aliceBeforeReward, "expected positive tail-drip staking rewards");

    // Alice unstakes cleanly
    await sendIxs(rpc, alice, [await buildUnstakeIx({ user: alice.address, amount: stakeAmt })]);
    cfg = await readConfig(rpc);
    assert.equal(cfg.totalStaked, 0n);
    assert.equal(await tokenBalance(rpc, await findStakeVaultPda()), 0n);

    // 7. Pause, poster rotation, and future epoch rejection
    await sendIxs(rpc, deployer, [await buildSetPausedIx({ authority: deployer.address, paused: true })]);
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleEpochCheckpointIx({
          poster: poster.address,
          throughEpoch: 3n,
          refSlot: 40n,
          root: hex32ToBytes(tree2.root),
          totalEntitled: totalEnt2,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "settle while paused must fail",
    );

    await sendIxs(rpc, deployer, [
      await buildSetPosterIx({ authority: deployer.address, newPoster: newPoster.address }),
      await buildSetPausedIx({ authority: deployer.address, paused: false }),
    ]);

    // Settle Epoch 3 and Epoch 4 cleanly, then verify incomplete Epoch 5 fails with EpochNotOver
    for (const ep of [3n, 4n]) {
      await sendIxs(rpc, newPoster, [
        await buildSettleEpochCheckpointIx({
          poster: newPoster.address,
          throughEpoch: ep,
          refSlot: 40n + ep,
          root: hex32ToBytes(tree2.root),
          totalEntitled: totalEnt2,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ]);
    }
    await expectTxFail(
      rpc,
      newPoster,
      [
        await buildSettleEpochCheckpointIx({
          poster: newPoster.address,
          throughEpoch: 5n,
          refSlot: 50n,
          root: hex32ToBytes(tree2.root),
          totalEntitled: totalEnt2,
          epochFeesMicroUsdc: 0n,
          epochPriceMicroUsdc: 50_000n,
        }),
      ],
      "future epoch 5 must fail with EpochNotOver",
    );

    cfg = await readConfig(rpc);
    assert.equal(cfg.latestEpoch, 4n);
    assert.equal(cfg.poster, newPoster.address);
  } finally {
    if (validator) {
      validator.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
