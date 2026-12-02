import { getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import { createSolanaRpc } from "@solana/kit";
import { sendAlert } from "./alerts.js";
import { loadConfig, loadKeypairSigner, parseCliFlags } from "./config.js";
import { fetchGlobalConfig, findAta } from "./hlo-program.js";
import { FlightIndexer, makeSolanaIndexerRpc, startFlightLogStream } from "./indexer.js";
import { makePublisher } from "./publish.js";
import { makeSolanaSeedRpc } from "./seed.js";
import { Store } from "./store.js";
import { runSweepAndBuyback } from "./sweep.js";
import { runCheckpointTick } from "./worker.js";

async function main() {
  const flags = parseCliFlags(process.argv.slice(2));
  const cfg = loadConfig(process.env);
  const rpc = createSolanaRpc(cfg.rpcUrl);
  const seedRpc = makeSolanaSeedRpc(rpc as never);
  const store = new Store(cfg.stateDir);
  const publisher = makePublisher(cfg);

  const workerSigner = await loadKeypairSigner(cfg.workerKeypairPath);
  const builderSigner = cfg.builderKeypairPath
    ? await loadKeypairSigner(cfg.builderKeypairPath)
    : undefined;

  const onChain = await fetchGlobalConfig(rpc, cfg.programId);
  const isDevnetMode = cfg.cluster !== "mainnet-beta";
  const builderWatchAccount = isDevnetMode
    ? await findAta(cfg.builderAuthority, cfg.usdcMint)
    : await getPhoenixTraderSubaccountAddress({
        authority: cfg.builderAuthority as never,
        traderPdaIndex: 0,
        subaccountIndex: 0,
      });

  const indexer = new FlightIndexer(store, makeSolanaIndexerRpc(rpc as never), {
    launchTime: Number(onChain.launchTime),
    builderAuthority: cfg.builderAuthority,
    builderTraderAccount: builderWatchAccount,
    mode: isDevnetMode ? "devnet" : "flight",
    usdcMint: cfg.usdcMint,
  });

  console.log(
    `HLO Solana worker starting (cluster=${cfg.cluster}, worker=${workerSigner.address}, builder=${cfg.builderAuthority}, dryRun=${flags.dryRun})`,
  );

  const runOnce = async (forceSweep: boolean) => {
    const tick = await runCheckpointTick({
      cfg,
      rpc,
      seedRpc,
      workerSigner,
      indexer,
      store,
      publisher,
      dryRun: flags.dryRun,
    });
    if (tick.settled) {
      console.log(
        `checkpoint minute=${tick.throughMinute} slot=${tick.refSlot} emitted=${tick.emitted} fees=${tick.fees} pops=${tick.pops} root=${tick.root?.slice(0, 14)}... tx=${tick.txSignature ?? "dry-run"}`,
      );
    }

    if (forceSweep || !flags.once) {
      try {
        const sweep = await runSweepAndBuyback({
          cfg,
          rpc,
          workerSigner,
          builderSigner,
          sweepNow: forceSweep,
          dryRun: flags.dryRun,
        });
        if (sweep.withdrawnMicroUsdc > 0n || sweep.hloBought > 0n || forceSweep) {
          console.log(
            `sweep dryRun=${sweep.dryRun} collateral=${sweep.phoenixCollateralMicroUsdc} withdrawn=${sweep.withdrawnMicroUsdc} admin=${sweep.adminUsdcSent} buybackUsdc=${sweep.buybackUsdcRouted} venue=${sweep.swapQuote?.venue ?? "none"} hloBought=${sweep.hloBought} burned=${sweep.hloBurned} toStakers=${sweep.hloToStakers}`,
          );
        }
      } catch (e) {
        await sendAlert(cfg.alertEnv, `sweep/buyback error: ${(e as Error).message}`);
      }
    }
  };

  if (flags.once || flags.sweepNow) {
    await runOnce(flags.sweepNow);
    return;
  }

  let running = true;
  let lastSweepAt = 0;
  let currentSealedMinute = Number(onChain.hasSettled ? onChain.latestMinute + 1n : 0n);

  const stream = startFlightLogStream({
    wsUrl: cfg.wsUrl,
    builderTraderAccount: builderWatchAccount,
    onSignature: (sig) => {
      void indexer.ingestSignature(sig, currentSealedMinute).catch((e) => {
        console.error(`ws ingest error: ${(e as Error).message}`);
      });
    },
    onError: (err) => console.error(err),
  });

  const stop = () => {
    running = false;
    stream.stop();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (running) {
    try {
      const tick = await runCheckpointTick({
        cfg,
        rpc,
        seedRpc,
        workerSigner,
        indexer,
        store,
        publisher,
        dryRun: flags.dryRun,
      });
      if (tick.settled && tick.throughMinute !== undefined) {
        currentSealedMinute = tick.throughMinute + 1;
        console.log(
          `checkpoint minute=${tick.throughMinute} slot=${tick.refSlot} emitted=${tick.emitted} fees=${tick.fees} pops=${tick.pops} tx=${tick.txSignature ?? "dry-run"}`,
        );
      }

      const now = Date.now();
      if (now - lastSweepAt >= cfg.sweepIntervalMs) {
        lastSweepAt = now;
        const sweep = await runSweepAndBuyback({
          cfg,
          rpc,
          workerSigner,
          builderSigner,
          sweepNow: false,
          dryRun: flags.dryRun,
        });
        if (sweep.withdrawnMicroUsdc > 0n || sweep.hloBought > 0n) {
          console.log(
            `sweep withdrawn=${sweep.withdrawnMicroUsdc} admin=${sweep.adminUsdcSent} buybackUsdc=${sweep.buybackUsdcRouted} venue=${sweep.swapQuote?.venue ?? "none"} hloBought=${sweep.hloBought} burned=${sweep.hloBurned}`,
          );
        }
      }
    } catch (e) {
      await sendAlert(cfg.alertEnv, `worker tick error: ${(e as Error).message}`);
    }

    await new Promise((r) => setTimeout(r, cfg.pollIntervalMs));
  }
}

main().catch((e) => {
  console.error(`fatal: ${(e as Error).message}`);
  process.exit(1);
});
