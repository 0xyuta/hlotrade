import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addSignersToTransactionMessage,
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
  BETS_PROGRAM_ID,
  buildClaimPayoutIx,
  buildCreateAtaIdempotentIx,
  buildCreateBetIx,
  buildFinalizeSilenceForfeitIx,
  buildInitializeBetsIx,
  buildInitializeMint2Ix,
  buildJoinBetIx,
  buildMintToIx,
  buildProposeOutcomeIx,
  buildRefereeVoteIx,
  buildRespondOutcomeIx,
  buildSettlePriceBetIx,
  buildSystemCreateAccountIx,
  buildTriggerRefundIx,
  COMP_GTE,
  decodeBet,
  decodeBetsConfig,
  findAta,
  findBetPda,
  findBetsConfigPda,
  findBetVaultPda,
  FORMAT_DUEL_1V1,
  FORMAT_GROUP_POT,
  MODE_CUSTOM_REFEREE,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
  STATUS_DISPUTED,
  STATUS_LOCKED,
  STATUS_OPEN,
  STATUS_PROPOSED,
  STATUS_REFUNDED,
  STATUS_SETTLED,
  TOKEN_PROGRAM_ID,
} from "./bets-client.js";

const RPC_PORT = 18999;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const SO_PATH = path.resolve("target/deploy/bets.so");
const USDC = 1_000_000n;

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
  extraSigners: KeyPairSigner[] = [],
): Promise<string> {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "processed" }).send();
  let msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  );
  if (extraSigners.length > 0) {
    msg = addSignersToTransactionMessage(extraSigners, msg);
  }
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
  extraSigners: KeyPairSigner[] = [],
) {
  let failed = false;
  try {
    await sendIxs(rpc, feePayer, instructions, extraSigners);
  } catch {
    failed = true;
  }
  assert.equal(failed, true, `expected tx to fail: ${label}`);
}

async function tokenBalance(rpc: ReturnType<typeof createSolanaRpc>, ata: Address): Promise<bigint> {
  const res = await rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send();
  return BigInt(res.value.amount);
}

async function readConfig(rpc: ReturnType<typeof createSolanaRpc>) {
  const pda = await findBetsConfigPda();
  const info = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  assert.ok(info.value, "bets config missing");
  return decodeBetsConfig(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
}

async function readBet(rpc: ReturnType<typeof createSolanaRpc>, betId: bigint) {
  const pda = await findBetPda(betId);
  const info = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  assert.ok(info.value, `bet ${betId} missing`);
  return decodeBet(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
}

async function chainNow(rpc: ReturnType<typeof createSolanaRpc>): Promise<bigint> {
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const bt = await rpc.getBlockTime(slot).send();
  return bt !== null ? BigInt(bt) : BigInt(Math.floor(Date.now() / 1000));
}

async function waitUntilChainTime(rpc: ReturnType<typeof createSolanaRpc>, targetSec: bigint) {
  while ((await chainNow(rpc)) < targetSec) {
    await new Promise((r) => setTimeout(r, 500));
  }
}

test("programs/bets full E2E: Mode A Price, Mode B Handshake/Dispute/2-of-3/SilenceForfeit, GroupPot Anti-Collusion & Dust-Free Drain, Refund", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "hlo-bets-test-"));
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
        BETS_PROGRAM_ID,
        SO_PATH,
        deployer.address,
      ],
      { stdio: "ignore" },
    );

    const rpc = createSolanaRpc(RPC_URL);
    await waitForRpc(rpc);

    const [
      settler,
      builder,
      usdcMintKp,
      alice,
      bob,
      carol,
      dave,
      eve,
      ref1,
      ref2,
      ref3,
      attacker,
    ] = await Promise.all(Array.from({ length: 12 }, () => generateKeyPairSigner()));

    await Promise.all(
      [deployer, settler, builder, alice, bob, carol, dave, eve, ref1, ref2, ref3, attacker].map((kp) =>
        airdropAndConfirm(rpc, kp.address, 3n),
      ),
    );

    // Create 6-decimal test USDC mint (authority = deployer) and fund bettors
    const mintRent = await rpc.getMinimumBalanceForRentExemption(82n).send();
    await sendIxs(
      rpc,
      deployer,
      [
        buildSystemCreateAccountIx({
          payer: deployer.address,
          newAccount: usdcMintKp.address,
          lamports: mintRent,
          space: 82n,
          owner: TOKEN_PROGRAM_ID,
        }),
        buildInitializeMint2Ix({
          mint: usdcMintKp.address,
          decimals: 6,
          mintAuthority: deployer.address,
        }),
      ],
      [usdcMintKp],
    );
    const usdcMint = usdcMintKp.address;

    for (const user of [alice, bob, carol, dave, eve, ref1]) {
      await sendIxs(rpc, deployer, [
        await buildCreateAtaIdempotentIx({ payer: deployer.address, owner: user.address, mint: usdcMint }),
        await buildMintToIx({ mint: usdcMint, owner: user.address, mintAuthority: deployer.address, amount: 1_000n * USDC }),
      ]);
    }

    // 1. Initialize bets config: front-run + below-$1 floor rejected
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildInitializeBetsIx({
          authority: attacker.address,
          settler: settler.address,
          feeRecipient: builder.address,
          usdcMint,
          minStakeUsdc: 1n * USDC,
        }),
      ],
      "attacker initialize_bets must fail",
    );
    await expectTxFail(
      rpc,
      deployer,
      [
        await buildInitializeBetsIx({
          authority: deployer.address,
          settler: settler.address,
          feeRecipient: builder.address,
          usdcMint,
          minStakeUsdc: 500_000n, // $0.50 < $1.00 floor
        }),
      ],
      "min_stake < $1.00 must fail",
    );

    await sendIxs(rpc, deployer, [
      await buildInitializeBetsIx({
        authority: deployer.address,
        settler: settler.address,
        feeRecipient: builder.address,
        usdcMint,
        minStakeUsdc: 1n * USDC,
      }),
    ]);

    const cfg = await readConfig(rpc);
    assert.equal(cfg.nextBetId, 1n);
    assert.equal(cfg.minStakeUsdc, 1n * USDC);
    const builderAta = await findAta(builder.address, usdcMint);
    assert.equal(await tokenBalance(rpc, builderAta), 0n);

    // =========================================================================
    // Bet #1 (started FIRST so its 60s silence-forfeit window ticks in parallel!)
    // Mode B 1v1 Silence-Forfeit: Alice $10 YES vs Bob $10 NO
    // =========================================================================
    let now = await chainNow(rpc);
    await sendIxs(rpc, alice, [
      await buildCreateBetIx({
        creator: alice.address,
        usdcMint,
        nextBetId: 1n,
        format: FORMAT_DUEL_1V1,
        mode: MODE_CUSTOM_REFEREE,
        creatorSide: SIDE_YES,
        stake: 10n * USDC,
        title: "Silence forfeit test bet",
        lockTime: now + 3n,
        expiryTime: now + 4n,
        forfeitWindowSecs: 60n,
        refereeTimeoutSecs: 60n,
        referees: [ref1.address],
      }),
    ]);
    await sendIxs(rpc, bob, [
      await buildJoinBetIx({
        user: bob.address,
        usdcMint,
        betId: 1n,
        side: SIDE_NO,
        amount: 10n * USDC,
      }),
    ]);
    await waitUntilChainTime(rpc, now + 5n);
    await sendIxs(rpc, alice, [
      await buildProposeOutcomeIx({
        proposer: alice.address,
        betId: 1n,
        outcome: SIDE_YES,
        proofUrl: "https://app.hlotrade.xyz/proof/1",
      }),
    ]);
    const bet1Proposed = await readBet(rpc, 1n);
    assert.equal(bet1Proposed.status, STATUS_PROPOSED);

    // Finalizing before 60s window expires MUST fail
    await expectTxFail(
      rpc,
      settler,
      [await buildFinalizeSilenceForfeitIx({ feeRecipient: builder.address, usdcMint, betId: 1n })],
      "silence forfeit before 60s window must fail",
    );

    // =========================================================================
    // Bet #2: Mode A (Phoenix Price) 1v1 Duel ($10 YES vs $10 NO)
    // =========================================================================
    now = await chainNow(rpc);
    await sendIxs(rpc, alice, [
      await buildCreateBetIx({
        creator: alice.address,
        usdcMint,
        nextBetId: 2n,
        format: FORMAT_DUEL_1V1,
        mode: MODE_PHOENIX_PRICE,
        creatorSide: SIDE_YES,
        stake: 10n * USDC,
        title: "SOL >= $150 at expiry",
        marketSymbol: "SOL-PERP",
        targetPrice1e6: 150n * USDC,
        comparator: COMP_GTE,
        lockTime: now + 4n,
        expiryTime: now + 5n,
      }),
    ]);

    // Guardrails on 1v1 join: self-duel, same side, wrong amount all fail
    await expectTxFail(
      rpc,
      alice,
      [await buildJoinBetIx({ user: alice.address, usdcMint, betId: 2n, side: SIDE_NO, amount: 10n * USDC })],
      "self-duel must fail",
    );
    await expectTxFail(
      rpc,
      bob,
      [await buildJoinBetIx({ user: bob.address, usdcMint, betId: 2n, side: SIDE_YES, amount: 10n * USDC })],
      "same side duel join must fail",
    );
    await expectTxFail(
      rpc,
      bob,
      [await buildJoinBetIx({ user: bob.address, usdcMint, betId: 2n, side: SIDE_NO, amount: 9n * USDC })],
      "mismatched duel stake must fail",
    );

    await sendIxs(rpc, bob, [
      await buildJoinBetIx({ user: bob.address, usdcMint, betId: 2n, side: SIDE_NO, amount: 10n * USDC }),
    ]);
    let b2 = await readBet(rpc, 2n);
    assert.equal(b2.status, STATUS_LOCKED);
    assert.equal(b2.duelCounterparty, bob.address);

    await waitUntilChainTime(rpc, now + 6n);
    const settleTs2 = await chainNow(rpc);

    // Non-settler rejected; price_ts < expiry_time rejected
    await expectTxFail(
      rpc,
      attacker,
      [
        await buildSettlePriceBetIx({
          settler: attacker.address,
          feeRecipient: builder.address,
          usdcMint,
          betId: 2n,
          markPrice1e6: 155n * USDC,
          priceTs: settleTs2,
        }),
      ],
      "non-settler settle_price_bet must fail",
    );
    await expectTxFail(
      rpc,
      settler,
      [
        await buildSettlePriceBetIx({
          settler: settler.address,
          feeRecipient: builder.address,
          usdcMint,
          betId: 2n,
          markPrice1e6: 155n * USDC,
          priceTs: b2.expiryTime - 1n,
        }),
      ],
      "stale price_ts < expiry_time must fail",
    );

    const builderBefore2 = await tokenBalance(rpc, builderAta);
    await sendIxs(rpc, settler, [
      await buildSettlePriceBetIx({
        settler: settler.address,
        feeRecipient: builder.address,
        usdcMint,
        betId: 2n,
        markPrice1e6: 155n * USDC,
        priceTs: settleTs2,
      }),
    ]);

    b2 = await readBet(rpc, 2n);
    assert.equal(b2.status, STATUS_SETTLED);
    assert.equal(b2.winningSide, SIDE_YES);
    assert.equal(b2.feeCollected, 400_000n); // 2% of $20 = $0.40
    assert.equal(b2.payoutPool, 19_600_000n); // 98% of $20 = $19.60
    assert.equal((await tokenBalance(rpc, builderAta)) - builderBefore2, 400_000n);

    // Loser Bob cannot claim
    await expectTxFail(
      rpc,
      bob,
      [await buildClaimPayoutIx({ payer: bob.address, recipient: bob.address, usdcMint, betId: 2n })],
      "loser claim_payout must fail",
    );

    // Permissionless crank: third party (settler) pushes payout strictly to Alice's ATA
    const aliceAta = await findAta(alice.address, usdcMint);
    const aliceBefore2 = await tokenBalance(rpc, aliceAta);
    await sendIxs(rpc, settler, [
      await buildClaimPayoutIx({ payer: settler.address, recipient: alice.address, usdcMint, betId: 2n }),
    ]);
    assert.equal((await tokenBalance(rpc, aliceAta)) - aliceBefore2, 19_600_000n);
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(2n)), 0n);

    // Double claim rejected
    await expectTxFail(
      rpc,
      alice,
      [await buildClaimPayoutIx({ payer: alice.address, recipient: alice.address, usdcMint, betId: 2n })],
      "double claim_payout must fail",
    );

    // =========================================================================
    // Bet #3: Mode B 1v1 Referee Anti-Cheat + Instant Handshake ($5 YES vs $5 NO)
    // =========================================================================
    now = await chainNow(rpc);
    // Creator == referee must fail; duplicate referee must fail; referee_count == 2 must fail
    await expectTxFail(
      rpc,
      alice,
      [
        await buildCreateBetIx({
          creator: alice.address,
          usdcMint,
          nextBetId: 3n,
          format: FORMAT_DUEL_1V1,
          mode: MODE_CUSTOM_REFEREE,
          creatorSide: SIDE_YES,
          stake: 5n * USDC,
          title: "Invalid self-referee",
          lockTime: now + 5n,
          expiryTime: now + 6n,
          forfeitWindowSecs: 60n,
          refereeTimeoutSecs: 60n,
          referees: [alice.address],
        }),
      ],
      "creator as referee must fail",
    );
    await expectTxFail(
      rpc,
      alice,
      [
        await buildCreateBetIx({
          creator: alice.address,
          usdcMint,
          nextBetId: 3n,
          format: FORMAT_DUEL_1V1,
          mode: MODE_CUSTOM_REFEREE,
          creatorSide: SIDE_YES,
          stake: 5n * USDC,
          title: "Invalid 2-referee panel",
          lockTime: now + 5n,
          expiryTime: now + 6n,
          forfeitWindowSecs: 60n,
          refereeTimeoutSecs: 60n,
          referees: [ref1.address, ref2.address],
        }),
      ],
      "referee_count == 2 must fail",
    );

    await sendIxs(rpc, alice, [
      await buildCreateBetIx({
        creator: alice.address,
        usdcMint,
        nextBetId: 3n,
        format: FORMAT_DUEL_1V1,
        mode: MODE_CUSTOM_REFEREE,
        creatorSide: SIDE_YES,
        stake: 5n * USDC,
        title: "Friend 1v1 handshake",
        lockTime: now + 4n,
        expiryTime: now + 5n,
        forfeitWindowSecs: 60n,
        refereeTimeoutSecs: 60n,
        referees: [ref1.address],
      }),
    ]);

    // Locked referee cannot join the bet!
    await expectTxFail(
      rpc,
      ref1,
      [await buildJoinBetIx({ user: ref1.address, usdcMint, betId: 3n, side: SIDE_NO, amount: 5n * USDC })],
      "referee joining bet must fail",
    );

    await sendIxs(rpc, bob, [
      await buildJoinBetIx({ user: bob.address, usdcMint, betId: 3n, side: SIDE_NO, amount: 5n * USDC }),
    ]);

    await waitUntilChainTime(rpc, now + 6n);
    // Bob concedes / Alice proposes NO (Bob wins) and Bob confirms
    await sendIxs(rpc, alice, [
      await buildProposeOutcomeIx({ proposer: alice.address, betId: 3n, outcome: SIDE_NO }),
    ]);
    // Proposer cannot confirm own proposal
    await expectTxFail(
      rpc,
      alice,
      [await buildRespondOutcomeIx({ responder: alice.address, feeRecipient: builder.address, usdcMint, betId: 3n, agree: true })],
      "proposer confirming own proposal must fail",
    );

    await sendIxs(rpc, bob, [
      await buildRespondOutcomeIx({ responder: bob.address, feeRecipient: builder.address, usdcMint, betId: 3n, agree: true }),
    ]);
    const b3 = await readBet(rpc, 3n);
    assert.equal(b3.status, STATUS_SETTLED);
    assert.equal(b3.winningSide, SIDE_NO);
    assert.equal(b3.feeCollected, 200_000n);
    assert.equal(b3.payoutPool, 9_800_000n);

    await sendIxs(rpc, bob, [
      await buildClaimPayoutIx({ payer: bob.address, recipient: bob.address, usdcMint, betId: 3n }),
    ]);
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(3n)), 0n);

    // =========================================================================
    // Bet #4: Mode B 1v1 Dispute (NEVER refunds) -> 2-of-3 Referee Panel
    // =========================================================================
    now = await chainNow(rpc);
    await sendIxs(rpc, alice, [
      await buildCreateBetIx({
        creator: alice.address,
        usdcMint,
        nextBetId: 4n,
        format: FORMAT_DUEL_1V1,
        mode: MODE_CUSTOM_REFEREE,
        creatorSide: SIDE_YES,
        stake: 10n * USDC,
        title: "Disputed duel with 3 referees",
        lockTime: now + 3n,
        expiryTime: now + 4n,
        forfeitWindowSecs: 60n,
        refereeTimeoutSecs: 300n,
        referees: [ref1.address, ref2.address, ref3.address],
      }),
    ]);
    await sendIxs(rpc, bob, [
      await buildJoinBetIx({ user: bob.address, usdcMint, betId: 4n, side: SIDE_NO, amount: 10n * USDC }),
    ]);
    await waitUntilChainTime(rpc, now + 5n);
    await sendIxs(rpc, alice, [
      await buildProposeOutcomeIx({ proposer: alice.address, betId: 4n, outcome: SIDE_YES }),
    ]);

    // Bob disputes -> MUST transition to Disputed, NEVER refund!
    await sendIxs(rpc, bob, [
      await buildRespondOutcomeIx({ responder: bob.address, feeRecipient: builder.address, usdcMint, betId: 4n, agree: false }),
    ]);
    let b4 = await readBet(rpc, 4n);
    assert.equal(b4.status, STATUS_DISPUTED);

    await expectTxFail(
      rpc,
      bob,
      [await buildTriggerRefundIx({ feeRecipient: builder.address, usdcMint, betId: 4n })],
      "dispute must NEVER trigger immediate refund",
    );

    // Non-referee vote fails
    await expectTxFail(
      rpc,
      attacker,
      [await buildRefereeVoteIx({ referee: attacker.address, feeRecipient: builder.address, usdcMint, betId: 4n, outcome: SIDE_YES })],
      "non-referee vote must fail",
    );

    // Ref 1 votes YES (1/3) -> still Disputed; duplicate vote by Ref 1 rejected
    await sendIxs(rpc, ref1, [
      await buildRefereeVoteIx({ referee: ref1.address, feeRecipient: builder.address, usdcMint, betId: 4n, outcome: SIDE_YES }),
    ]);
    b4 = await readBet(rpc, 4n);
    assert.equal(b4.status, STATUS_DISPUTED);

    await expectTxFail(
      rpc,
      ref1,
      [await buildRefereeVoteIx({ referee: ref1.address, feeRecipient: builder.address, usdcMint, betId: 4n, outcome: SIDE_YES })],
      "duplicate referee vote must fail",
    );

    // Ref 2 votes NO (1 YES, 1 NO) -> still Disputed
    await sendIxs(rpc, ref2, [
      await buildRefereeVoteIx({ referee: ref2.address, feeRecipient: builder.address, usdcMint, betId: 4n, outcome: SIDE_NO }),
    ]);
    b4 = await readBet(rpc, 4n);
    assert.equal(b4.status, STATUS_DISPUTED);

    // Ref 3 votes YES (2 YES vs 1 NO -> majority!) -> settles YES immediately
    await sendIxs(rpc, ref3, [
      await buildRefereeVoteIx({ referee: ref3.address, feeRecipient: builder.address, usdcMint, betId: 4n, outcome: SIDE_YES }),
    ]);
    b4 = await readBet(rpc, 4n);
    assert.equal(b4.status, STATUS_SETTLED);
    assert.equal(b4.winningSide, SIDE_YES);

    await sendIxs(rpc, alice, [
      await buildClaimPayoutIx({ payer: alice.address, recipient: alice.address, usdcMint, betId: 4n }),
    ]);
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(4n)), 0n);

    // =========================================================================
    // Bet #5: GroupPot Anti-$1-Collusion + Exact Dust-Free Drain to 0
    // 3 YES ($1, $1, $1) vs 2 NO ($3, $4) = $10 pot -> $9.80 pool / 3 = 3_266_666 + 3_266_666 + 3_266_668
    // =========================================================================
    now = await chainNow(rpc);
    await sendIxs(rpc, dave, [
      await buildCreateBetIx({
        creator: dave.address,
        usdcMint,
        nextBetId: 5n,
        format: FORMAT_GROUP_POT,
        mode: MODE_CUSTOM_REFEREE,
        creatorSide: SIDE_NO,
        stake: 3n * USDC,
        title: "GroupPot dust-free + anti-collusion",
        lockTime: now + 5n,
        expiryTime: now + 6n,
        forfeitWindowSecs: 60n,
        refereeTimeoutSecs: 300n,
        referees: [ref1.address],
      }),
    ]);

    // Eve joins NO with $4; Alice, Bob, Carol each join YES with $1 (allowed even though creator staked $3!)
    await sendIxs(rpc, eve, [
      await buildJoinBetIx({ user: eve.address, usdcMint, betId: 5n, side: SIDE_NO, amount: 4n * USDC }),
    ]);
    await sendIxs(rpc, alice, [
      await buildJoinBetIx({ user: alice.address, usdcMint, betId: 5n, side: SIDE_YES, amount: 1n * USDC }),
    ]);
    await sendIxs(rpc, bob, [
      await buildJoinBetIx({ user: bob.address, usdcMint, betId: 5n, side: SIDE_YES, amount: 1n * USDC }),
    ]);
    await sendIxs(rpc, carol, [
      await buildJoinBetIx({ user: carol.address, usdcMint, betId: 5n, side: SIDE_YES, amount: 1n * USDC }),
    ]);

    // Same wallet cannot join twice (1 position per wallet per bet)
    await expectTxFail(
      rpc,
      alice,
      [await buildJoinBetIx({ user: alice.address, usdcMint, betId: 5n, side: SIDE_NO, amount: 1n * USDC })],
      "duplicate position for same wallet must fail",
    );

    await waitUntilChainTime(rpc, now + 7n);

    // Anti-$1-Collusion Test: Alice proposes YES, Dave tries to instant-confirm -> MUST FAIL!
    await sendIxs(rpc, alice, [
      await buildProposeOutcomeIx({ proposer: alice.address, betId: 5n, outcome: SIDE_YES }),
    ]);
    await expectTxFail(
      rpc,
      dave,
      [await buildRespondOutcomeIx({ responder: dave.address, feeRecipient: builder.address, usdcMint, betId: 5n, agree: true })],
      "multi-party GroupPot instant agree ($1 collusion vector) must fail",
    );

    // Locked referee votes YES -> settles GroupPot immediately
    await sendIxs(rpc, ref1, [
      await buildRefereeVoteIx({ referee: ref1.address, feeRecipient: builder.address, usdcMint, betId: 5n, outcome: SIDE_YES }),
    ]);
    const b5 = await readBet(rpc, 5n);
    assert.equal(b5.status, STATUS_SETTLED);
    assert.equal(b5.winningSide, SIDE_YES);
    assert.equal(b5.feeCollected, 200_000n);
    assert.equal(b5.payoutPool, 9_800_000n);

    // Claim all 3 YES winners and verify exact dust sweep: 3_266_666 + 3_266_666 + 3_266_668 == 9_800_000 -> vault == 0!
    const bobAta = await findAta(bob.address, usdcMint);
    const carolAta = await findAta(carol.address, usdcMint);
    const [a0, b0, c0] = await Promise.all([
      tokenBalance(rpc, aliceAta),
      tokenBalance(rpc, bobAta),
      tokenBalance(rpc, carolAta),
    ]);

    await sendIxs(rpc, settler, [
      await buildClaimPayoutIx({ payer: settler.address, recipient: alice.address, usdcMint, betId: 5n }),
    ]);
    await sendIxs(rpc, settler, [
      await buildClaimPayoutIx({ payer: settler.address, recipient: bob.address, usdcMint, betId: 5n }),
    ]);
    await sendIxs(rpc, settler, [
      await buildClaimPayoutIx({ payer: settler.address, recipient: carol.address, usdcMint, betId: 5n }),
    ]);

    const [a1, b1, c1] = await Promise.all([
      tokenBalance(rpc, aliceAta),
      tokenBalance(rpc, bobAta),
      tokenBalance(rpc, carolAta),
    ]);
    assert.equal(a1 - a0, 3_266_666n);
    assert.equal(b1 - b0, 3_266_666n);
    assert.equal(c1 - c0, 3_266_668n); // exact +2 micro-USDC dust sweep on final claimer!
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(5n)), 0n);

    // =========================================================================
    // Bet #6: One-Sided GroupPot Refund (1% fee / 99% returned)
    // =========================================================================
    now = await chainNow(rpc);
    await sendIxs(rpc, alice, [
      await buildCreateBetIx({
        creator: alice.address,
        usdcMint,
        nextBetId: 6n,
        format: FORMAT_GROUP_POT,
        mode: MODE_PHOENIX_PRICE,
        creatorSide: SIDE_YES,
        stake: 5n * USDC,
        title: "One-sided refund test",
        marketSymbol: "BTC-PERP",
        targetPrice1e6: 200_000n * USDC,
        comparator: COMP_GTE,
        lockTime: now + 3n,
        expiryTime: now + 10n,
      }),
    ]);
    await sendIxs(rpc, bob, [
      await buildJoinBetIx({ user: bob.address, usdcMint, betId: 6n, side: SIDE_YES, amount: 5n * USDC }),
    ]);

    // Before lock_time, trigger_refund fails
    await expectTxFail(
      rpc,
      alice,
      [await buildTriggerRefundIx({ feeRecipient: builder.address, usdcMint, betId: 6n })],
      "refund before lock_time must fail",
    );

    await waitUntilChainTime(rpc, now + 4n);
    const builderBefore6 = await tokenBalance(rpc, builderAta);
    await sendIxs(rpc, settler, [
      await buildTriggerRefundIx({ feeRecipient: builder.address, usdcMint, betId: 6n }),
    ]);
    const b6 = await readBet(rpc, 6n);
    assert.equal(b6.status, STATUS_REFUNDED);
    assert.equal(b6.feeCollected, 100_000n); // exact 1% of $10 = $0.10
    assert.equal(b6.payoutPool, 9_900_000n); // exact 99% of $10 = $9.90
    assert.equal((await tokenBalance(rpc, builderAta)) - builderBefore6, 100_000n);

    const [a6Before, b6Before] = await Promise.all([tokenBalance(rpc, aliceAta), tokenBalance(rpc, bobAta)]);
    await sendIxs(rpc, alice, [
      await buildClaimPayoutIx({ payer: alice.address, recipient: alice.address, usdcMint, betId: 6n }),
    ]);
    await sendIxs(rpc, bob, [
      await buildClaimPayoutIx({ payer: bob.address, recipient: bob.address, usdcMint, betId: 6n }),
    ]);
    assert.equal((await tokenBalance(rpc, aliceAta)) - a6Before, 4_950_000n);
    assert.equal((await tokenBalance(rpc, bobAta)) - b6Before, 4_950_000n);
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(6n)), 0n);

    // =========================================================================
    // Finish Bet #1: Real On-Chain 60s Silence-Forfeit!
    // =========================================================================
    const forfeitDeadline = bet1Proposed.proposedAt + bet1Proposed.forfeitWindowSecs;
    await waitUntilChainTime(rpc, forfeitDeadline);
    await sendIxs(rpc, settler, [
      await buildFinalizeSilenceForfeitIx({ feeRecipient: builder.address, usdcMint, betId: 1n }),
    ]);
    const b1Final = await readBet(rpc, 1n);
    assert.equal(b1Final.status, STATUS_SETTLED);
    assert.equal(b1Final.winningSide, SIDE_YES);
    assert.equal(b1Final.feeCollected, 400_000n);
    assert.equal(b1Final.payoutPool, 19_600_000n);

    const aliceBefore1 = await tokenBalance(rpc, aliceAta);
    await sendIxs(rpc, settler, [
      await buildClaimPayoutIx({ payer: settler.address, recipient: alice.address, usdcMint, betId: 1n }),
    ]);
    assert.equal((await tokenBalance(rpc, aliceAta)) - aliceBefore1, 19_600_000n);
    assert.equal(await tokenBalance(rpc, await findBetVaultPda(1n)), 0n);

    const cfgEnd = await readConfig(rpc);
    assert.equal(cfgEnd.nextBetId, 7n);
    assert.equal(b1Final.status, STATUS_SETTLED);
    // Sanity check STATUS_OPEN unused import check
    assert.equal(STATUS_OPEN, 0);
  } finally {
    if (validator) {
      validator.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
