import {
  applyCheckpoint,
  buildTree,
  deserializeState,
  hex32ToBytes,
  MINUTE,
  newCalcState,
  popMinimum,
  popOdds,
  quietMinuteFrom,
  serializeState,
  type Addr,
  type CalcState,
} from "@hlo/calc";
import { createSolanaRpc, type Address, type KeyPairSigner } from "@solana/kit";
import {
  buildCheckpointFiles,
  checkpointPath,
  LATEST_PATH,
  type PopEntry,
} from "./checkpoint-files.js";
import type { Config } from "./config.js";
import {
  buildSettleCheckpointIx,
  fetchClaimedMap,
  fetchGlobalConfig,
  sendAndConfirmIxs,
} from "./hlo-program.js";
import type { FlightIndexer } from "./indexer.js";
import { toJson, type Publisher } from "./publish.js";
import { fetchMinuteSeeds, type SeedRpc } from "./seed.js";
import type { Store } from "./store.js";

export interface WorkerPersistedState {
  v: 1;
  calcJson: string;
  lastRefinedTotal: string;
  lastSeedSlot: string;
  lastPopMinute: number;
  pops: PopEntry[];
  /** Highest minute already published; immutable once written (Guardrail #1). */
  publishedThroughMinute: number;
}

export interface CheckpointTickResult {
  settled: boolean;
  dryRun: boolean;
  throughMinute?: number;
  refSlot?: bigint;
  root?: string;
  totalEntitled?: bigint;
  emitted?: bigint;
  fees?: bigint;
  pops?: number;
  txSignature?: string;
}

/**
 * Executes one idempotent checkpoint settlement tick:
 * 1. Syncs on-chain `GlobalConfig` (`launchTime`, `totalBurned`, `totalRefined`, `latestMinute`).
 * 2. Polls new Flight fills into `FlightIndexer` (deduped by `(signature, ixIndex)`).
 * 3. Resolves minute seed blockhashes efficiently (`transactionDetails: "none"`, `rewards: false`).
 * 4. Runs `@hlo/calc::applyCheckpoint`, builds domain-separated SHA-256 Merkle tree.
 * 5. Publishes immutable checkpoint files + `latest.json` + sharded `users/<xx>.json`.
 * 6. Submits `settle_checkpoint` signed by `workerSigner` (`worker.json`).
 */
export async function runCheckpointTick(args: {
  cfg: Config;
  rpc: ReturnType<typeof createSolanaRpc>;
  seedRpc: SeedRpc;
  workerSigner: KeyPairSigner;
  indexer: FlightIndexer;
  store: Store;
  publisher: Publisher;
  dryRun: boolean;
  nowSecOverride?: number;
}): Promise<CheckpointTickResult> {
  const { cfg, rpc, seedRpc, workerSigner, indexer, store, publisher, dryRun } = args;

  const onChain = await fetchGlobalConfig(rpc, cfg.programId);
  if (onChain.paused) return { settled: false, dryRun };

  const launchTime = Number(onChain.launchTime);
  const odds = popOdds(cfg.cluster);

  const saved = store.readJson<WorkerPersistedState | null>("worker-state", null);
  const calc: CalcState = saved ? deserializeState(saved.calcJson) : newCalcState(launchTime, odds);
  const prevRefinedTotal = saved ? BigInt(saved.lastRefinedTotal) : 0n;
  const publishedThroughMinute = saved ? saved.publishedThroughMinute : -1;

  // Determine current Solana slot & block time
  const refSlot = await seedRpc.getSlot();
  let refMeta = await seedRpc.getBlockMeta(refSlot);
  let refBlockTime = refMeta?.blockTime ?? args.nowSecOverride ?? Math.floor(Date.now() / 1000);
  if (args.nowSecOverride !== undefined) refBlockTime = args.nowSecOverride;

  const latestCompletedMinute = Math.floor((refBlockTime - launchTime) / MINUTE) - 1;
  if (latestCompletedMinute < calc.nextMinute) {
    // Poll fills anyway so they are persisted promptly even before minute end
    await indexer.pollNewFills(calc.nextMinute);
    return { settled: false, dryRun };
  }

  // Bound per-tick catch-up span to 20 minutes so long restarts settle incrementally without RPC bursts
  const throughMinute = Math.min(latestCompletedMinute, calc.nextMinute + 19);

  // Strict immutability guard (Guardrail #1): never re-settle an already-published minute
  if (throughMinute <= publishedThroughMinute) {
    return { settled: false, dryRun };
  }

  // Pull any missed fills via poller (deduped by (signature, ixIndex))
  await indexer.pollNewFills(calc.nextMinute);

  const rows = indexer.rowsForRange(calc.nextMinute, throughMinute);
  // If nobody holds points yet, skip getBlock lookups for empty pre-activity catch-up minutes
  const skipQuietBeforeMinute =
    calc.pointsTotal === 0n
      ? rows.length > 0
        ? rows[0].minute
        : throughMinute
      : undefined;
  const activeSpan = throughMinute - (skipQuietBeforeMinute ?? calc.nextMinute) + 5;
  const estSlotsBack = BigInt(Math.max(5, activeSpan)) * 200n;
  const startSlot = saved ? BigInt(saved.lastSeedSlot) : refSlot > estSlotsBack ? refSlot - estSlotsBack : 0n;

  const seeds = await fetchMinuteSeeds(seedRpc, {
    launchTime,
    fromMinute: calc.nextMinute,
    throughMinute,
    startSlot,
    refSlot,
    skipQuietBeforeMinute,
    odds,
  });

  // Fetch UserClaim PDAs for all wallets with prior or new earnings
  const knownUsers = new Set<Addr>([...calc.earned.keys(), ...rows.map((r) => r.user)]);
  const claimed = await fetchClaimedMap(rpc, [...knownUsers] as Address[], cfg.programId);

  const refinedDelta =
    onChain.totalRefined >= prevRefinedTotal ? onChain.totalRefined - prevRefinedTotal : 0n;

  const res = applyCheckpoint(calc, {
    throughMinute,
    refBlock: refSlot,
    rows,
    seeds,
    burned: onChain.totalBurned,
    refined: refinedDelta,
    claimed,
    minimum: popMinimum(cfg.cluster),
    quietFrom: quietMinuteFrom(cfg.cluster),
  });

  const tree = buildTree(res.entitlements);
  const files = buildCheckpointFiles({
    cluster: cfg.cluster,
    programId: cfg.programId,
    odds,
    result: res,
    rows,
    tree,
    priorPops: saved?.pops ?? [],
    priorLastPopMinute: saved?.lastPopMinute ?? -1,
    publishedAt: Math.floor(Date.now() / 1000),
  });

  if (dryRun) {
    return {
      settled: true,
      dryRun: true,
      throughMinute: res.throughMinute,
      refSlot,
      root: tree.root,
      totalEntitled: res.totalEntitled,
      emitted: res.emitted,
      fees: res.fees,
      pops: res.pops.length,
    };
  }

  // Settle on-chain first (monotonic minute & entitlement enforced by program)
  const settleIx = await buildSettleCheckpointIx({
    poster: workerSigner.address,
    throughMinute: BigInt(res.throughMinute),
    refSlot,
    root: hex32ToBytes(tree.root),
    totalEntitled: res.totalEntitled,
    programId: cfg.programId,
  });
  const txSignature = await sendAndConfirmIxs(rpc, workerSigner, [settleIx], {
    priorityMicroLamports: cfg.priorityMicroLamports,
  });

  // Publish immutable checkpoint archive, sharded user files, and latest.json
  await publisher.put(checkpointPath(res.throughMinute), toJson(files.checkpoint), "application/json", {
    maxAgeSeconds: 31_536_000,
  });
  for (const [relPath, userFile] of files.userFiles) {
    await publisher.put(relPath, toJson(userFile), "application/json", {
      maxAgeSeconds: 0,
      gzip: true,
    });
  }
  await publisher.put(LATEST_PATH, toJson(files.latest), "application/json", { maxAgeSeconds: 0 });

  // Persist worker state atomically AFTER on-chain settlement & publish succeed
  const nextSaved: WorkerPersistedState = {
    v: 1,
    calcJson: serializeState(calc),
    lastRefinedTotal: onChain.totalRefined.toString(),
    lastSeedSlot: seeds[seeds.length - 1].block.toString(),
    lastPopMinute: files.lastPopMinute,
    pops: files.pops,
    publishedThroughMinute: res.throughMinute,
  };
  store.writeJson("worker-state", nextSaved);
  indexer.pruneMinutesBefore(calc.nextMinute);

  return {
    settled: true,
    dryRun: false,
    throughMinute: res.throughMinute,
    refSlot,
    root: tree.root,
    totalEntitled: res.totalEntitled,
    emitted: res.emitted,
    fees: res.fees,
    pops: res.pops.length,
    txSignature,
  };
}
