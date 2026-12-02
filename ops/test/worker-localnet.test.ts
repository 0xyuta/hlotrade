import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hex32ToBytes, splitClaim90_10, type Addr } from "@hlo/calc";
import {
  AccountRole,
  createSolanaRpc,
  generateKeyPairSigner,
  lamports,
  type Address,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { checkpointPath, LATEST_PATH, userFilePath, type LatestFile, type UserFile } from "../src/checkpoint-files.js";
import type { Config } from "../src/config.js";
import { parseFlightFillsFromTx, type RawFlightTx } from "../src/flight-parser.js";
import {
  anchorDisc,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  buildInitializeIx,
  concatBytes,
  DEFAULT_HLO_PROGRAM_ID,
  fetchGlobalConfig,
  findAta,
  findClaimPda,
  findConfigPda,
  findMintPda,
  sendAndConfirmIxs,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  u32Le,
  u64Le,
  USDC_MINT_MAINNET,
} from "../src/hlo-program.js";
import { FlightIndexer, type IndexerRpc } from "../src/indexer.js";
import { LocalPublisher } from "../src/publish.js";
import { makeSolanaSeedRpc } from "../src/seed.js";
import { Store } from "../src/store.js";
import { runCheckpointTick } from "../src/worker.js";

const RPC_PORT = 18921;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const SO_PATH = path.resolve(new URL("../../target/deploy/hlo.so", import.meta.url).pathname);

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/flight-mainnet-txs.json", import.meta.url), "utf8"),
) as { batched: RawFlightTx };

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

async function buildClaimIx(user: Address, entitlement: bigint, proof: Uint8Array[]): Promise<Instruction> {
  const [config, hloMint, userClaim] = await Promise.all([
    findConfigPda(),
    findMintPda(),
    findClaimPda(user),
  ]);
  const userHloAta = await findAta(user, hloMint);
  return {
    programAddress: DEFAULT_HLO_PROGRAM_ID,
    accounts: [
      { address: user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: hloMint, role: AccountRole.WRITABLE },
      { address: userClaim, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("claim"), u64Le(entitlement), u32Le(proof.length), ...proof),
  };
}

describe("Full localnet Solana worker loop (indexer -> seed -> calc -> R2/local publish -> settle_checkpoint -> claim)", () => {
  it("runs dry-run safely, settles once idempotently, and produces a live claimable on-chain Merkle proof", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "hlo-worker-e2e-"));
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
          SO_PATH,
          deployer.address,
        ],
        { stdio: "ignore" },
      );

      const rpc = createSolanaRpc(RPC_URL);
      await waitForRpc(rpc);

      const [worker, treasury, alice] = await Promise.all([
        generateKeyPairSigner(),
        generateKeyPairSigner(),
        generateKeyPairSigner(),
      ]);

      await Promise.all([
        airdrop(rpc, deployer.address, 5n),
        airdrop(rpc, worker.address, 2n),
        airdrop(rpc, alice.address, 2n),
      ]);

      // Wait for at least slot 2 so blockhash/blockTime are populated on validator
      for (let i = 0; i < 30; i++) {
        if ((await rpc.getSlot().send()) >= 2n) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const curSlot = await rpc.getSlot().send();
      const seedRpc = makeSolanaSeedRpc(rpc as never);
      const curBlock = await seedRpc.getBlockMeta(curSlot);
      const nowSec = curBlock?.blockTime ?? Math.floor(Date.now() / 1000);
      const launchTime = nowSec - 90; // minute 0 already completed (minute 0 ends at nowSec - 30)

      await sendAndConfirmIxs(rpc, deployer, [
        await buildInitializeIx({
          authority: deployer.address,
          poster: worker.address,
          treasury: treasury.address,
          launchTime: BigInt(launchTime),
        }),
      ]);

      // Feed real mainnet batched Flight tx remapped to minute 0 & owned by `alice`
      const realFill = parseFlightFillsFromTx(fixtures.batched)[0];
      const remappedTx: RawFlightTx = {
        ...fixtures.batched,
        blockTime: launchTime + 15, // inside minute 0
      };

      const indexerRpc: IndexerRpc = {
        async getSignaturesForAddress() {
          return [{ signature: remappedTx.signature, err: null }];
        },
        async getTransaction(sig) {
          return sig === remappedTx.signature ? remappedTx : null;
        },
        async resolveTraderOwner() {
          return alice.address as Addr;
        },
      };

      const cfg: Config = {
        cluster: "localnet",
        rpcUrl: RPC_URL,
        wsUrl: `ws://127.0.0.1:${RPC_PORT + 1}`,
        programId: DEFAULT_HLO_PROGRAM_ID,
        usdcMint: USDC_MINT_MAINNET,
        phoenixApiUrl: "https://perp-api.phoenix.trade",
        builderAuthority: realFill.builderAuthority as Address,
        treasuryAddress: treasury.address,
        workerKeypairPath: "/unused-in-test",
        stateDir,
        publish: { kind: "local", dir: pubDir },
        slippageBps: 100,
        sweepMinMicroUsdc: 5_000_000n,
        minBuyMicroUsdc: 1_000_000n,
        pollIntervalMs: 15_000,
        sweepIntervalMs: 600_000,
        priorityMicroLamports: 0n,
        alertEnv: {},
      };

      const store = new Store(stateDir);
      const publisher = new LocalPublisher(pubDir);
      const indexer = new FlightIndexer(store, indexerRpc, {
        launchTime,
        builderAuthority: realFill.builderAuthority,
        builderTraderAccount: realFill.builderTraderAccount as Address,
      });

      // 1. Dry-run: computes checkpoint but publishes nothing & sends no tx
      const dry = await runCheckpointTick({
        cfg,
        rpc,
        seedRpc,
        workerSigner: worker,
        indexer,
        store,
        publisher,
        dryRun: true,
        nowSecOverride: nowSec,
      });
      expect(dry.settled).toBe(true);
      expect(dry.dryRun).toBe(true);
      expect(dry.throughMinute).toBe(0);
      expect(dry.fees).toBe(realFill.collectedFeeMicroUsdc);
      expect(existsSync(path.join(pubDir, LATEST_PATH))).toBe(false);
      expect((await fetchGlobalConfig(rpc)).hasSettled).toBe(false);

      // 2. Real run: publishes latest.json, checkpoints/0.json, users/<xx>.json and settles on-chain
      const live = await runCheckpointTick({
        cfg,
        rpc,
        seedRpc,
        workerSigner: worker,
        indexer,
        store,
        publisher,
        dryRun: false,
        nowSecOverride: nowSec,
      });
      expect(live.settled).toBe(true);
      expect(live.throughMinute).toBe(0);
      expect(live.txSignature).toBeTruthy();
      expect(existsSync(path.join(pubDir, LATEST_PATH))).toBe(true);
      expect(existsSync(path.join(pubDir, checkpointPath(0)))).toBe(true);

      const latest = JSON.parse(readFileSync(path.join(pubDir, LATEST_PATH), "utf8")) as LatestFile;
      expect(latest.throughMinute).toBe(0);
      expect(latest.root).toBe(live.root);

      // 3. Restart fresh worker + indexer on same Store: idempotent, does NOT double-settle or mutate minute 0
      const restartedStore = new Store(stateDir);
      const restartedIndexer = new FlightIndexer(restartedStore, indexerRpc, {
        launchTime,
        builderAuthority: realFill.builderAuthority,
        builderTraderAccount: realFill.builderTraderAccount as Address,
      });
      const second = await runCheckpointTick({
        cfg,
        rpc,
        seedRpc,
        workerSigner: worker,
        indexer: restartedIndexer,
        store: restartedStore,
        publisher,
        dryRun: false,
        nowSecOverride: nowSec,
      });
      expect(second.settled).toBe(false);

      // 4. Alice reads her published sharded user file and claims on-chain against the worker's settled root!
      const uPath = path.join(pubDir, userFilePath(alice.address as Addr));
      const userFile = JSON.parse(readFileSync(uPath, "utf8")) as UserFile;
      const entry = userFile.users[alice.address];
      expect(entry).toBeDefined();
      const ent = BigInt(entry.entitlement);
      expect(ent).toBeGreaterThan(0n);

      await sendAndConfirmIxs(rpc, alice, [
        await buildClaimIx(alice.address, ent, entry.proof.map(hex32ToBytes)),
      ]);

      const hloMint = await findMintPda();
      const aliceAta = await findAta(alice.address, hloMint);
      const aliceBal = BigInt((await rpc.getTokenAccountBalance(aliceAta, { commitment: "confirmed" }).send()).value.amount);
      const expected = splitClaim90_10(ent);
      expect(aliceBal).toBe(expected.paid);
      expect((await fetchGlobalConfig(rpc)).totalRefined).toBe(expected.refined);
    } finally {
      if (validator) {
        validator.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 400));
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 40_000);
});
