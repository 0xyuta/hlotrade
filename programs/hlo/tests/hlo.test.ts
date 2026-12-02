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
  applyCheckpoint,
  buildTree,
  bytesToHex32,
  hex32ToBytes,
  HLO,
  MAX_SUPPLY,
  newCalcState,
  POOL_RESERVE,
  popsAt,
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
  buildSettleCheckpointIx,
  buildStakeIx,
  buildUnstakeIx,
  decodeGlobalConfig,
  findAta,
  findConfigPda,
  findMintPda,
  findRewardVaultPda,
  findStakeVaultPda,
  HLO_PROGRAM_ID,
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
  throw new Error(`tx confirmation timed out: ${sig}, sim=${JSON.stringify(sim.value.err)}, logs=${JSON.stringify(sim.value.logs)}`);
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

function seedHash(minute: number, odds: number, wantPop: boolean) {
  const buf = new Uint8Array(32);
  for (let i = 1; ; i++) {
    buf[31] = i & 0xff;
    buf[30] = (i >>> 8) & 0xff;
    const h = bytesToHex32(buf);
    if (popsAt(h, minute, odds) === wantPop) return h;
  }
}

test("HLO Solana program end-to-end with @hlo/calc", async () => {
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
    const launchTime = nowSec - 600n; // 10 completed minutes for fast testing

    // 1. Front-run protection: attacker cannot call initialize
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildInitializeIx({
          authority: attacker.address,
          poster: poster.address,
          treasury: treasury.address,
          launchTime,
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
        launchTime,
      }),
    ]);

    const hloMint = await findMintPda();
    const treasuryAta = await findAta(treasury.address, hloMint);
    assert.equal(await tokenBalance(rpc, treasuryAta), POOL_RESERVE);
    assert.equal(await mintSupply(rpc, hloMint), POOL_RESERVE);

    // 2. Run @hlo/calc for minute 0 (alice 3000, bob 1000 micro-USDC fees) with a vault pop!
    const calc = newCalcState(Number(launchTime), 60);
    const r0 = applyCheckpoint(calc, {
      throughMinute: 0,
      refBlock: 10n,
      rows: [
        { minute: 0, user: alice.address as Addr, fee: 300_000n },
        { minute: 0, user: bob.address as Addr, fee: 100_000n },
      ],
      seeds: [{ minute: 0, block: 10n, hash: seedHash(0, 60, true) }],
      burned: 0n,
      refined: 0n,
      claimed: new Map(),
      minimum: { fromMinute: 0, units: 100_000n },
      quietFrom: 0,
    });
    const tree0 = buildTree(r0.entitlements);

    // Non-poster cannot settle
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildSettleCheckpointIx({
          poster: attacker.address,
          throughMinute: 0n,
          refSlot: 10n,
          root: hex32ToBytes(tree0.root),
          totalEntitled: r0.totalEntitled,
        }),
      ],
      "non-poster settle must fail",
    );

    // Future minute cannot settle
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleCheckpointIx({
          poster: poster.address,
          throughMinute: 999n,
          refSlot: 10n,
          root: hex32ToBytes(tree0.root),
          totalEntitled: r0.totalEntitled,
        }),
      ],
      "future minute must fail",
    );

    // Valid minute 0 settlement
    await sendIxs(rpc, poster, [
      await buildSettleCheckpointIx({
        poster: poster.address,
        throughMinute: 0n,
        refSlot: 10n,
        root: hex32ToBytes(tree0.root),
        totalEntitled: r0.totalEntitled,
      }),
    ]);

    // Guardrail 2: monotonic minute & total_entitled enforcement
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleCheckpointIx({
          poster: poster.address,
          throughMinute: 0n,
          refSlot: 11n,
          root: hex32ToBytes(tree0.root),
          totalEntitled: r0.totalEntitled,
        }),
      ],
      "non-monotonic minute must fail",
    );

    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleCheckpointIx({
          poster: poster.address,
          throughMinute: 1n,
          refSlot: 11n,
          root: hex32ToBytes(tree0.root),
          totalEntitled: r0.totalEntitled - 1n,
        }),
      ],
      "decreasing total_entitled must fail",
    );

    // 3. Alice claims with real @hlo/calc domain-separated SHA-256 Merkle proof (90% paid, 10% refined)
    const aliceEntry = tree0.proofs.get(alice.address as Addr)!;
    const aliceProofBytes = aliceEntry.proof.map(hex32ToBytes);

    // Tampered entitlement rejected
    await expectTxFail(
      rpc,
      alice,
      [
        await buildClaimIx({
          user: alice.address,
          entitlement: aliceEntry.entitlement + 1n,
          proof: aliceProofBytes,
        }),
      ],
      "tampered claim entitlement must fail",
    );

    await sendIxs(rpc, alice, [
      await buildClaimIx({
        user: alice.address,
        entitlement: aliceEntry.entitlement,
        proof: aliceProofBytes,
      }),
    ]);

    const aliceSplit = splitClaim90_10(aliceEntry.entitlement);
    const aliceAta = await findAta(alice.address, hloMint);
    assert.equal(await tokenBalance(rpc, aliceAta), aliceSplit.paid);

    let cfg = await readConfig(rpc);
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
          entitlement: aliceEntry.entitlement,
          proof: aliceProofBytes,
        }),
      ],
      "double claim must fail",
    );

    // 4. Minute 1 feeds Alice's 10% refining to unclaimed Bob, settles, and Bob claims
    const r1 = applyCheckpoint(calc, {
      throughMinute: 1,
      refBlock: 20n,
      rows: [], // quiet minute: 0 trader HLO, 0.1 HLO vault, plus Alice's refining -> Bob
      seeds: [{ minute: 1, block: 20n, hash: seedHash(1, 60, false) }],
      burned: cfg.totalBurned,
      refined: cfg.totalRefined,
      claimed: new Map([[alice.address as Addr, aliceEntry.entitlement]]),
      minimum: { fromMinute: 0, units: 100_000n },
      quietFrom: 0,
    });
    const tree1 = buildTree(r1.entitlements);
    await sendIxs(rpc, poster, [
      await buildSettleCheckpointIx({
        poster: poster.address,
        throughMinute: 1n,
        refSlot: 20n,
        root: hex32ToBytes(tree1.root),
        totalEntitled: r1.totalEntitled,
      }),
    ]);

    const bobEntry = tree1.proofs.get(bob.address as Addr)!;
    assert.equal(bobEntry.entitlement, r0.entitlements.get(bob.address as Addr)! + aliceSplit.refined);
    await sendIxs(rpc, bob, [
      await buildClaimIx({
        user: bob.address,
        entitlement: bobEntry.entitlement,
        proof: bobEntry.proof.map(hex32ToBytes),
      }),
    ]);
    const bobSplit = splitClaim90_10(bobEntry.entitlement);
    const bobAta = await findAta(bob.address, hloMint);
    assert.equal(await tokenBalance(rpc, bobAta), bobSplit.paid);
    assert.equal(await mintSupply(rpc, hloMint), POOL_RESERVE + aliceSplit.paid + bobSplit.paid);
    assert.ok((await mintSupply(rpc, hloMint)) <= MAX_SUPPLY);

    // 5. Guardrail 3: record_buyback with 0 stakers -> 90% burned, 10% held safely in undripped_rewards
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

    // Alice stakes half her HLO; undripped_rewards must remain intact (zero retroactive capture)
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

    // 6. Pause & poster rotation
    await sendIxs(rpc, deployer, [await buildSetPausedIx({ authority: deployer.address, paused: true })]);
    await expectTxFail(
      rpc,
      poster,
      [
        await buildSettleCheckpointIx({
          poster: poster.address,
          throughMinute: 2n,
          refSlot: 30n,
          root: hex32ToBytes(tree1.root),
          totalEntitled: r1.totalEntitled,
        }),
      ],
      "settle while paused must fail",
    );

    await sendIxs(rpc, deployer, [
      await buildSetPosterIx({ authority: deployer.address, newPoster: newPoster.address }),
      await buildSetPausedIx({ authority: deployer.address, paused: false }),
    ]);
    await sendIxs(rpc, newPoster, [
      await buildSettleCheckpointIx({
        poster: newPoster.address,
        throughMinute: 2n,
        refSlot: 30n,
        root: hex32ToBytes(tree1.root),
        totalEntitled: r1.totalEntitled,
      }),
    ]);
    cfg = await readConfig(rpc);
    assert.equal(cfg.latestMinute, 2n);
    assert.equal(cfg.poster, newPoster.address);
  } finally {
    if (validator) {
      validator.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
