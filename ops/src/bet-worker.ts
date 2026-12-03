import { pathToFileURL } from "node:url";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  applyEpochCheckpoint,
  buildTree,
  deserializeEpochState,
  epochOf,
  hex32ToBytes,
  newEpochCalcState,
  popMinimum,
  popOdds,
  serializeEpochState,
  type Addr,
  type BetSettlementInput,
  type EpochCalcState,
  type EpochCheckpointResult,
  type Hash32,
} from "@hlo/calc";
import { createSolanaRpc, type Address, type KeyPairSigner } from "@solana/kit";
import { sendAlert } from "./alerts.js";
import {
  buildClaimPayoutIx,
  buildFinalizeSilenceForfeitIx,
  buildSettlePriceBetIx,
  buildTriggerRefundIx,
  fetchAllBetsAndPositions,
  fetchBetsConfig,
  isRefundEligible,
  MODE_CUSTOM_REFEREE,
  MODE_PHOENIX_PRICE,
  SIDE_YES,
  STATUS_LOCKED,
  STATUS_OPEN,
  STATUS_PROPOSED,
  STATUS_REFUNDED,
  STATUS_SETTLED,
  type BetAccountData,
  type PositionAccountData,
} from "./bets-program.js";
import {
  betCardPath,
  betFilePath,
  BETS_INDEX_PATH,
  buildBetPublicView,
  buildBetsIndexFile,
  buildEpochFiles,
  epochPath,
  LATEST_PATH,
  type EpochPopEntry,
} from "./checkpoint-files.js";
import { loadConfig, loadKeypairSigner, parseCliFlags, type Config } from "./config.js";
import {
  buildSettleEpochCheckpointIx,
  fetchClaimedMap,
  fetchGlobalConfig,
  sendAndConfirmIxs,
} from "./hlo-program.js";
import { OG_CARD_RENDER_VERSION, renderBetOgPng } from "./og-card.js";
import { EpochPriceSampler, PhoenixMarkPriceBuffer, type PhoenixPriceFeed } from "./price-oracle.js";
import { makePublisher, toJson, type Publisher } from "./publish.js";
import { fetchActiveEpochSeed, makeSolanaSeedRpc, type SeedRpc } from "./seed.js";
import { Store } from "./store.js";

export interface BetWorkerPersistedState {
  v: 2;
  calcJson: string;
  lastRefinedTotal: string;
  lastSeedSlot: string;
  lastPopEpoch: number;
  pops: EpochPopEntry[];
  publishedThroughEpoch: number;
  latestRoot: Hash32 | null;
  accountedBetIds: string[];
  publishedBetHashes: Record<string, string>;
  publishedBetCardHashes?: Record<string, string>;
  publishedBetsIndexHash: string | null;
}

export interface BetWorkerTickResult {
  dryRun: boolean;
  indexedBets: number;
  priceBetsSettled: number;
  silenceForfeitsFinalized: number;
  refundsTriggered: number;
  payoutsClaimed: number;
  spotPriceMicroUsdc: bigint | null;
  epochsSettled: number[];
  latestEpoch: number | null;
  latestRoot: string | null;
  txSignatures: string[];
}

const BLOCKHASH_PUBLISH_INTERVAL_SECS = 20;
let lastBlockhashPublishSec = 0;

function sha256Hex(text: string): string {
  return Buffer.from(sha256(new TextEncoder().encode(text))).toString("hex");
}

function betToSettlementInput(
  bet: BetAccountData,
  positions: readonly PositionAccountData[],
  targetEpoch: number,
): BetSettlementInput {
  return {
    betId: bet.betId,
    epoch: targetEpoch,
    outcome: bet.status === STATUS_SETTLED ? "settled" : "refunded",
    feeCollected: bet.feeCollected,
    winningSide: bet.status === STATUS_SETTLED ? (bet.winningSide === SIDE_YES ? "yes" : "no") : undefined,
    positions: positions.map((p) => ({
      user: p.user as Addr,
      side: p.side === SIDE_YES ? "yes" : "no",
      stake: p.amount,
    })),
  };
}

/**
 * Executes ONE tick of the continuous 10s Bet & Epoch worker (ZERO instant buybacks):
 * 1. Syncs on-chain `GlobalConfig`, `BetsConfig`, and all `Bet` + `Position` PDAs.
 * 2. Samples live Raydium pool HLO spot price (60s Devnet / 5m Mainnet) dynamically by mint.
 * 3. Polls live Phoenix Mark Prices and auto-settles expired Mode A bets (`expiry <= price_ts <= now + 30`).
 * 4. Permissionlessly cranks Mode B `finalize_silence_forfeit`, eligible `trigger_refund`, and `claim_payout`.
 * 5. Publishes changed `bets/<id>.json` and `bets/index.json` to R2.
 * 6. Settles completed epochs strictly 1-by-1 via `settle_epoch_checkpoint`:
 *    - Quiet `fees === 0` epochs skip `getBlock` seed resolution completely, emit 0 HLO, never roll the vault.
 *    - Active `fees > 0` epochs resolve Solana blockhash seed, roll 1-in-odds vault pop, settle on-chain,
 *      and publish `epochs/<e>.json`, changed `users/<xx>.json`, and `latest.json`.
 */
export async function runBetWorkerTick(args: {
  cfg: Config;
  rpc: ReturnType<typeof createSolanaRpc>;
  seedRpc: SeedRpc;
  workerSigner: KeyPairSigner;
  priceFeed: PhoenixPriceFeed;
  priceSampler: EpochPriceSampler;
  store: Store;
  publisher: Publisher;
  dryRun: boolean;
  nowSecOverride?: number;
  catchupPaceMs?: number;
}): Promise<BetWorkerTickResult> {
  const { cfg, rpc, seedRpc, workerSigner, priceFeed, priceSampler, store, publisher, dryRun } = args;
  const txSignatures: string[] = [];

  const [onChain, betsConfig] = await Promise.all([
    fetchGlobalConfig(rpc, cfg.programId),
    fetchBetsConfig(rpc, cfg.betsProgramId),
  ]);

  const epochLaunchTime = Number(onChain.epochLaunchTime);
  const epochSeconds = Number(onChain.epochSeconds);
  const odds = popOdds(cfg.cluster);

  // 1. Sample dynamic-vault Raydium pool HLO price (never hardcodes token0 = HLO)
  let spotPriceMicroUsdc: bigint | null = null;
  try {
    spotPriceMicroUsdc = await priceSampler.maybeSample({
      rpc,
      pool: cfg.raydiumPool,
      usdcMint: cfg.usdcMint,
      hloMint: onChain.hloMint,
      intervalMs: cfg.priceSampleIntervalMs,
      force: priceSampler.latestPriceMicroUsdc() === null,
      nowMs: args.nowSecOverride !== undefined ? args.nowSecOverride * 1000 : Date.now(),
    });
  } catch (e) {
    console.error(`pool price sample warning: ${(e as Error).message}`);
    spotPriceMicroUsdc = priceSampler.latestPriceMicroUsdc();
  }

  // Determine canonical Solana slot & block time (1 lightweight getBlockTime call, zero getBlock calls)
  const refSlot = await seedRpc.getSlot();
  let refBlockTime = args.nowSecOverride;
  if (refBlockTime === undefined) {
    const bt = seedRpc.getBlockTime ? await seedRpc.getBlockTime(refSlot) : (await seedRpc.getBlockMeta(refSlot))?.blockTime;
    refBlockTime = bt ?? Math.floor(Date.now() / 1000);
  }
  const nowBig = BigInt(refBlockTime);

  // 2. Refresh Phoenix Mark Price ring buffer (non-fatal if upstream momentarily blips)
  try {
    await priceFeed.poll(refBlockTime);
  } catch (e) {
    console.error(`phoenix mark price poll warning: ${(e as Error).message}`);
  }

  // 3. Index all on-chain Bet and Position PDAs
  let { bets, positionsByBet } = await fetchAllBetsAndPositions(rpc, cfg.betsProgramId);

  let priceBetsSettled = 0;
  let silenceForfeitsFinalized = 0;
  let refundsTriggered = 0;
  let payoutsClaimed = 0;

  if (!dryRun && !betsConfig.paused) {
    let stateMutated = false;

    // 3a. Mode A auto-settlement (`settle_price_bet`)
    for (const bet of bets) {
      if (
        bet.mode === MODE_PHOENIX_PRICE &&
        (bet.status === STATUS_OPEN || bet.status === STATUS_LOCKED) &&
        bet.yesTotal > 0n &&
        bet.noTotal > 0n &&
        nowBig >= bet.expiryTime
      ) {
        const snap = priceFeed.getSettlementPrice(bet.marketSymbol, Number(bet.expiryTime), refBlockTime);
        if (!snap) continue;
        try {
          const ix = await buildSettlePriceBetIx({
            settler: workerSigner.address,
            feeRecipient: betsConfig.feeRecipient,
            usdcMint: betsConfig.usdcMint,
            betId: bet.betId,
            markPrice1e6: snap.price1e6,
            priceTs: BigInt(snap.tsSec),
            programId: cfg.betsProgramId,
          });
          const sig = await sendAndConfirmIxs(rpc, workerSigner, [ix], {
            priorityMicroLamports: cfg.priorityMicroLamports,
          });
          txSignatures.push(sig);
          priceBetsSettled++;
          stateMutated = true;
        } catch (e) {
          console.error(`settle_price_bet #${bet.betId} error: ${(e as Error).message}`);
        }
      }
    }

    // 3b. Mode B permissionless silence-forfeit crank (`finalize_silence_forfeit`)
    for (const bet of bets) {
      if (
        bet.mode === MODE_CUSTOM_REFEREE &&
        bet.status === STATUS_PROPOSED &&
        nowBig >= bet.proposedAt + bet.forfeitWindowSecs
      ) {
        try {
          const ix = await buildFinalizeSilenceForfeitIx({
            feeRecipient: betsConfig.feeRecipient,
            usdcMint: betsConfig.usdcMint,
            betId: bet.betId,
            programId: cfg.betsProgramId,
          });
          const sig = await sendAndConfirmIxs(rpc, workerSigner, [ix], {
            priorityMicroLamports: cfg.priorityMicroLamports,
          });
          txSignatures.push(sig);
          silenceForfeitsFinalized++;
          stateMutated = true;
        } catch (e) {
          console.error(`finalize_silence_forfeit #${bet.betId} error: ${(e as Error).message}`);
        }
      }
    }

    // 3c. Permissionless refund crank (`trigger_refund`)
    for (const bet of bets) {
      if (isRefundEligible(bet, nowBig)) {
        try {
          const ix = await buildTriggerRefundIx({
            feeRecipient: betsConfig.feeRecipient,
            usdcMint: betsConfig.usdcMint,
            betId: bet.betId,
            programId: cfg.betsProgramId,
          });
          const sig = await sendAndConfirmIxs(rpc, workerSigner, [ix], {
            priorityMicroLamports: cfg.priorityMicroLamports,
          });
          txSignatures.push(sig);
          refundsTriggered++;
          stateMutated = true;
        } catch (e) {
          console.error(`trigger_refund #${bet.betId} error: ${(e as Error).message}`);
        }
      }
    }

    if (stateMutated) {
      ({ bets, positionsByBet } = await fetchAllBetsAndPositions(rpc, cfg.betsProgramId));
    }

    // 3d. Permissionless payout crank (`claim_payout`) so winners & refunded users receive USDC automatically
    const MAX_CLAIMS_PER_TICK = 12;
    let claimsMutated = false;
    for (const bet of bets) {
      if (payoutsClaimed >= MAX_CLAIMS_PER_TICK) break;
      if (bet.status !== STATUS_SETTLED && bet.status !== STATUS_REFUNDED) continue;
      const isRefund = bet.status === STATUS_REFUNDED;
      const positions = positionsByBet.get(bet.betId) ?? [];
      for (const pos of positions) {
        if (payoutsClaimed >= MAX_CLAIMS_PER_TICK) break;
        if (pos.claimed) continue;
        if (!isRefund && pos.side !== bet.winningSide) continue;
        try {
          const ix = await buildClaimPayoutIx({
            payer: workerSigner.address,
            recipient: pos.user,
            usdcMint: betsConfig.usdcMint,
            betId: bet.betId,
            programId: cfg.betsProgramId,
          });
          const sig = await sendAndConfirmIxs(rpc, workerSigner, [ix], {
            priorityMicroLamports: cfg.priorityMicroLamports,
          });
          txSignatures.push(sig);
          payoutsClaimed++;
          claimsMutated = true;
        } catch (e) {
          console.error(`claim_payout #${bet.betId} user=${pos.user} error: ${(e as Error).message}`);
        }
      }
    }

    if (claimsMutated) {
      ({ bets, positionsByBet } = await fetchAllBetsAndPositions(rpc, cfg.betsProgramId));
    }
  }

  // Load persisted worker state
  const saved = store.readJson<BetWorkerPersistedState | null>("bet-worker-state", null);
  const calc: EpochCalcState = saved
    ? deserializeEpochState(saved.calcJson)
    : newEpochCalcState({
        epochLaunchTime,
        epochSeconds,
        eMax: onChain.eMax,
        pMinMicroUsdc: onChain.pMinMicroUsdc,
        odds,
      });

  const expectedNextOnChain = onChain.hasSettled ? Number(onChain.latestEpoch) + 1 : 0;
  if (calc.nextEpoch !== expectedNextOnChain) {
    throw new Error(
      `state mismatch: local calc.nextEpoch=${calc.nextEpoch} but on-chain expects ${expectedNextOnChain} (check STATE_DIR)`,
    );
  }

  const publishedBetHashes: Record<string, string> = { ...(saved?.publishedBetHashes ?? {}) };
  const publishedBetCardHashes: Record<string, string> = { ...(saved?.publishedBetCardHashes ?? {}) };
  let publishedBetsIndexHash = saved?.publishedBetsIndexHash ?? null;
  const accountedBetIds = new Set<string>(saved?.accountedBetIds ?? []);

  // 4. Publish updated bets/<id>.json, bets/<id>.png OG cards, and bets/index.json (content-hash deduped)
  const publishNow = Math.floor(Date.now() / 1000);
  const betViews = bets.map((bet) =>
    buildBetPublicView({
      cluster: cfg.cluster,
      betsProgramId: cfg.betsProgramId,
      bet,
      positions: positionsByBet.get(bet.betId) ?? [],
      epochLaunchTime,
      epochSeconds,
      updatedAt: publishNow,
    }),
  );

  let betsFeedChanged = false;
  if (!dryRun) {
    for (const view of betViews) {
      // Hash without volatile `updatedAt` so unchanged bets are never re-uploaded
      const { updatedAt: _u, ...stableView } = view;
      const hash = sha256Hex(toJson(stableView));
      if (publishedBetHashes[view.betId] !== hash) {
        await publisher.put(betFilePath(view.betId), toJson(view), "application/json", { maxAgeSeconds: 5 });
        publishedBetHashes[view.betId] = hash;
        betsFeedChanged = true;
      }
      const cardHash = `${OG_CARD_RENDER_VERSION}:${hash}`;
      if (publishedBetCardHashes[view.betId] !== cardHash) {
        try {
          const pngBytes = renderBetOgPng(view);
          await publisher.put(betCardPath(view.betId), pngBytes, "image/png", { maxAgeSeconds: 300 });
          publishedBetCardHashes[view.betId] = cardHash;
          betsFeedChanged = true;
        } catch (e) {
          console.error(`og card render/upload #${view.betId} error: ${(e as Error).message}`);
        }
      }
    }
    const indexObj = buildBetsIndexFile({
      cluster: cfg.cluster,
      betsProgramId: cfg.betsProgramId,
      hloProgramId: cfg.programId,
      views: betViews,
      updatedAt: publishNow,
    });
    const { updatedAt: _iu, ...stableIndex } = indexObj;
    const indexHash = sha256Hex(toJson(stableIndex));
    if (publishedBetsIndexHash !== indexHash) {
      await publisher.put(BETS_INDEX_PATH, toJson(indexObj), "application/json", { maxAgeSeconds: 5 });
      publishedBetsIndexHash = indexHash;
      betsFeedChanged = true;
    }

    // Publish a fresh confirmed blockhash every 20s so Cloudflare Worker Blinks POST never trips public RPC 429s
    if (publishNow - lastBlockhashPublishSec >= BLOCKHASH_PUBLISH_INTERVAL_SECS) {
      try {
        const bh = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
        await publisher.put(
          "blockhash.json",
          toJson({
            blockhash: String(bh.blockhash),
            lastValidBlockHeight: bh.lastValidBlockHeight.toString(),
            updatedAt: publishNow,
          }),
          "application/json",
          { maxAgeSeconds: 10 },
        );
        lastBlockhashPublishSec = publishNow;
      } catch {
        // Non-fatal; retry next tick
      }
    }
  }

  // 5. Strict 1-by-1 Epoch Settlement (Model A Smooth, losers-only, fast 0-fee catch-up)
  const safetyLag = args.nowSecOverride !== undefined ? 0 : 2;
  const latestCompletedEpoch = Math.floor((refBlockTime - safetyLag - epochLaunchTime) / epochSeconds) - 1;

  let prevRefinedTotal = saved ? BigInt(saved.lastRefinedTotal) : 0n;
  let lastSeedSlot = saved ? BigInt(saved.lastSeedSlot) : refSlot > 5000n ? refSlot - 5000n : 0n;
  let pops: EpochPopEntry[] = saved?.pops ?? [];
  let lastPopEpoch = saved?.lastPopEpoch ?? -1;
  let publishedThroughEpoch = saved?.publishedThroughEpoch ?? -1;
  let latestRoot: Hash32 | null = saved?.latestRoot ?? null;

  const epochsSettled: number[] = [];
  let lastBatchFiles: ReturnType<typeof buildEpochFiles> | null = null;
  let lastBatchResult: EpochCheckpointResult | null = null;
  let lastBatchHadUserChange = false;
  let epoch0ArchiveFiles: ReturnType<typeof buildEpochFiles> | null = null;

  if (!onChain.paused && calc.nextEpoch <= latestCompletedEpoch) {
    // Group unaccounted settled/refunded bets by their closing epoch
    const betsByEpoch = new Map<number, BetSettlementInput[]>();
    for (const bet of bets) {
      if (bet.status !== STATUS_SETTLED && bet.status !== STATUS_REFUNDED) continue;
      if (accountedBetIds.has(bet.betId.toString())) continue;
      const rawEpoch =
        bet.settledAt > 0n ? epochOf(epochLaunchTime, epochSeconds, Number(bet.settledAt)) : calc.nextEpoch;
      const targetEpoch = Math.max(calc.nextEpoch, rawEpoch);
      if (targetEpoch > latestCompletedEpoch) continue;
      let list = betsByEpoch.get(targetEpoch);
      if (!list) betsByEpoch.set(targetEpoch, (list = []));
      list.push(betToSettlementInput(bet, positionsByBet.get(bet.betId) ?? [], targetEpoch));
    }

    const paceMs = args.catchupPaceMs ?? (cfg.cluster === "localnet" ? 0 : 350);

    for (let step = 0; step < cfg.maxCatchupEpochsPerTick && calc.nextEpoch <= latestCompletedEpoch; step++) {
      const epoch = calc.nextEpoch;
      if (epoch <= publishedThroughEpoch) break;

      const epochBets = betsByEpoch.get(epoch) ?? [];
      const hasSettledBets = epochBets.some((b) => b.outcome === "settled");

      // Refresh on-chain refined/burned counters on the first step or before any active epoch
      const chainSnap = step === 0 || hasSettledBets ? await fetchGlobalConfig(rpc, cfg.programId) : onChain;
      const refinedDelta =
        chainSnap.totalRefined >= prevRefinedTotal ? chainSnap.totalRefined - prevRefinedTotal : 0n;

      const needClaimedMap = hasSettledBets || refinedDelta > 0n || calc.refiningCarry > 0n;
      const knownUsers = needClaimedMap
        ? new Set<Addr>([
            ...calc.earned.keys(),
            ...epochBets.flatMap((b) => b.positions.map((p) => p.user)),
          ])
        : new Set<Addr>();
      const claimed =
        needClaimedMap && knownUsers.size > 0
          ? await fetchClaimedMap(rpc, [...knownUsers] as Address[], cfg.programId)
          : new Map<string, bigint>();

      let seed = undefined;
      let epochPriceMicroUsdc = chainSnap.pMinMicroUsdc;

      if (hasSettledBets) {
        // Active epoch (fees > 0): resolve real Solana blockhash seed + median Raydium pool price
        const estStartSlot = lastSeedSlot > 0n ? lastSeedSlot : refSlot > 2000n ? refSlot - 2000n : 0n;
        seed = await fetchActiveEpochSeed(seedRpc, {
          epochLaunchTime,
          epochSeconds,
          epoch,
          startSlot: estStartSlot,
          refSlot,
        });
        lastSeedSlot = seed.slot;

        const epochStartSec = epochLaunchTime + epoch * epochSeconds;
        const epochEndSec = epochStartSec + epochSeconds;
        epochPriceMicroUsdc = priceSampler.medianPriceForEpoch({
          epochStartSec,
          epochEndSec,
          pMinMicroUsdc: chainSnap.pMinMicroUsdc,
          fallbackPriceMicroUsdc: spotPriceMicroUsdc,
        });
      }
      // Quiet 0-fee epochs: ZERO getBlock calls, epochPriceMicroUsdc = P_min, never rolls the vault!

      const prevTotalEntitled = [...calc.earned.values()].reduce((a, b) => a + b, 0n);
      const res = applyEpochCheckpoint(calc, {
        epoch,
        refSlot,
        bets: epochBets,
        epochPriceMicroUsdc,
        seed,
        burned: chainSnap.totalBurned,
        refined: refinedDelta,
        claimed,
        minimum: popMinimum(cfg.cluster),
      });

      const userEntChanged =
        hasSettledBets || res.totalEntitled !== prevTotalEntitled || latestRoot === null;
      const tree = buildTree(res.entitlements);
      const files = buildEpochFiles({
        cluster: cfg.cluster,
        hloProgramId: cfg.programId,
        betsProgramId: cfg.betsProgramId,
        epochLaunchTime,
        epochSeconds,
        odds,
        result: res,
        tree,
        spotPriceMicroUsdc: spotPriceMicroUsdc ?? chainSnap.pMinMicroUsdc,
        totalBurned: chainSnap.totalBurned,
        totalRefined: chainSnap.totalRefined,
        totalStaked: chainSnap.totalStaked,
        priorPops: pops,
        priorLastPopEpoch: lastPopEpoch,
        publishedAt: Math.floor(Date.now() / 1000),
      });

      if (dryRun) {
        epochsSettled.push(epoch);
        latestRoot = tree.root;
        break;
      }

      const settleIx = await buildSettleEpochCheckpointIx({
        poster: workerSigner.address,
        throughEpoch: BigInt(epoch),
        refSlot,
        root: hex32ToBytes(tree.root),
        totalEntitled: res.totalEntitled,
        epochFeesMicroUsdc: res.epochFeesMicroUsdc,
        epochPriceMicroUsdc: res.effectivePriceMicroUsdc,
        programId: cfg.programId,
      });
      const sig = await sendAndConfirmIxs(rpc, workerSigner, [settleIx], {
        priorityMicroLamports: cfg.priorityMicroLamports,
      });
      txSignatures.push(sig);
      epochsSettled.push(epoch);

      // Update state immediately after each confirmed on-chain epoch settlement
      for (const b of epochBets) accountedBetIds.add(b.betId.toString());
      prevRefinedTotal = chainSnap.totalRefined;
      pops = files.pops;
      lastPopEpoch = files.lastPopEpoch;
      publishedThroughEpoch = epoch;
      latestRoot = tree.root;
      lastBatchFiles = files;
      lastBatchResult = res;
      if (userEntChanged) lastBatchHadUserChange = true;
      if (epoch === 0) epoch0ArchiveFiles = files;

      const stateSnapshot: BetWorkerPersistedState = {
        v: 2,
        calcJson: serializeEpochState(calc),
        lastRefinedTotal: prevRefinedTotal.toString(),
        lastSeedSlot: lastSeedSlot.toString(),
        lastPopEpoch,
        pops,
        publishedThroughEpoch,
        latestRoot,
        accountedBetIds: [...accountedBetIds],
        publishedBetHashes,
        publishedBetCardHashes,
        publishedBetsIndexHash,
      };
      store.writeJson("bet-worker-state", stateSnapshot);

      // Publish active epochs immediately and stop the batch (1 active epoch per tick)
      if (hasSettledBets) {
        await publisher.put(epochPath(epoch), toJson(files.epochFile), "application/json", {
          maxAgeSeconds: 31_536_000,
        });
        for (const [relPath, userFile] of files.userFiles) {
          await publisher.put(relPath, toJson(userFile), "application/json", {
            maxAgeSeconds: 0,
            gzip: true,
          });
        }
        await publisher.put(LATEST_PATH, toJson(files.latest), "application/json", { maxAgeSeconds: 0 });
        lastBatchFiles = null; // already published!
        break;
      }

      if (paceMs > 0 && step + 1 < cfg.maxCatchupEpochsPerTick && calc.nextEpoch <= latestCompletedEpoch) {
        await new Promise((r) => setTimeout(r, paceMs));
      }
    }

    // Publish batch tip (plus Epoch 0 if settled in this batch) to R2 cleanly after quiet catch-up
    if (!dryRun && lastBatchFiles && lastBatchResult) {
      if (epoch0ArchiveFiles && lastBatchResult.epoch !== 0) {
        await publisher.put(epochPath(0), toJson(epoch0ArchiveFiles.epochFile), "application/json", {
          maxAgeSeconds: 31_536_000,
        });
      }
      await publisher.put(epochPath(lastBatchResult.epoch), toJson(lastBatchFiles.epochFile), "application/json", {
        maxAgeSeconds: 31_536_000,
      });
      if (lastBatchHadUserChange) {
        for (const [relPath, userFile] of lastBatchFiles.userFiles) {
          await publisher.put(relPath, toJson(userFile), "application/json", {
            maxAgeSeconds: 0,
            gzip: true,
          });
        }
      }
      await publisher.put(LATEST_PATH, toJson(lastBatchFiles.latest), "application/json", { maxAgeSeconds: 0 });
    }
  }
  if (!dryRun && betsFeedChanged && epochsSettled.length === 0) {
    // Persist updated bet content & OG card hashes even when no epoch settled this tick
    const stateSnapshot: BetWorkerPersistedState = {
      v: 2,
      calcJson: serializeEpochState(calc),
      lastRefinedTotal: prevRefinedTotal.toString(),
      lastSeedSlot: lastSeedSlot.toString(),
      lastPopEpoch,
      pops,
      publishedThroughEpoch,
      latestRoot,
      accountedBetIds: [...accountedBetIds],
      publishedBetHashes,
      publishedBetCardHashes,
      publishedBetsIndexHash,
    };
    store.writeJson("bet-worker-state", stateSnapshot);
  }

  return {
    dryRun,
    indexedBets: bets.length,
    priceBetsSettled,
    silenceForfeitsFinalized,
    refundsTriggered,
    payoutsClaimed,
    spotPriceMicroUsdc,
    epochsSettled,
    latestEpoch: publishedThroughEpoch >= 0 ? publishedThroughEpoch : null,
    latestRoot,
    txSignatures,
  };
}

/** Runs the continuous 10s Bet & Epoch worker daemon (zero instant buybacks). */
export async function runBetWorkerDaemon(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const flags = parseCliFlags(argv);
  const cfg = loadConfig(process.env);
  const rpc = createSolanaRpc(cfg.rpcUrl);
  const seedRpc = makeSolanaSeedRpc(rpc as never);
  const store = new Store(cfg.stateDir);
  const publisher = makePublisher(cfg);
  const workerSigner = await loadKeypairSigner(cfg.workerKeypairPath);
  const priceFeed = new PhoenixMarkPriceBuffer({ phoenixApiUrl: cfg.phoenixApiUrl, rpcUrl: cfg.rpcUrl });
  const priceSampler = new EpochPriceSampler(store);

  console.log(
    `HLO Bet & Epoch worker starting (cluster=${cfg.cluster}, hlo=${cfg.programId}, bets=${cfg.betsProgramId}, worker=${workerSigner.address}, pollMs=${cfg.pollIntervalMs}, dryRun=${flags.dryRun})`,
  );

  let running = true;
  const stop = () => {
    running = false;
    priceFeed.dispose();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  do {
    try {
      const tick = await runBetWorkerTick({
        cfg,
        rpc,
        seedRpc,
        workerSigner,
        priceFeed,
        priceSampler,
        store,
        publisher,
        dryRun: flags.dryRun,
      });
      if (
        tick.epochsSettled.length > 0 ||
        tick.priceBetsSettled > 0 ||
        tick.silenceForfeitsFinalized > 0 ||
        tick.refundsTriggered > 0 ||
        tick.payoutsClaimed > 0 ||
        flags.once
      ) {
        const pxStr =
          tick.spotPriceMicroUsdc !== null ? `$${(Number(tick.spotPriceMicroUsdc) / 1e6).toFixed(4)}` : "n/a";
        console.log(
          `tick bets=${tick.indexedBets} priceSettled=${tick.priceBetsSettled} forfeits=${tick.silenceForfeitsFinalized} refunds=${tick.refundsTriggered} claims=${tick.payoutsClaimed} spotHlo=${pxStr} epochs=[${tick.epochsSettled.join(",")}] latestEpoch=${tick.latestEpoch ?? "none"} txs=${tick.txSignatures.length}`,
        );
      }
    } catch (e) {
      await sendAlert(cfg.alertEnv, `bet-worker tick error: ${(e as Error).message}`);
    }

    if (flags.once || !running) break;
    await new Promise((r) => setTimeout(r, cfg.pollIntervalMs));
  } while (running);

  priceFeed.dispose();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runBetWorkerDaemon().catch((e) => {
    console.error(`fatal: ${(e as Error).message}`);
    process.exit(1);
  });
}
