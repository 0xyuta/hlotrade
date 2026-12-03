import { pathToFileURL } from "node:url";
import { createSolanaRpc } from "@solana/kit";
import { sendAlert } from "./alerts.js";
import { loadConfig, loadKeypairSigner, parseCliFlags, type Config } from "./config.js";
import { runSweepAndBuyback, type SweepReport } from "./sweep.js";

/**
 * Standalone Hourly VM Buyback Cron (Bucket 1 — completely decoupled from bet settlement).
 *
 * Sweeps accumulated USDC fees from `builder` (`fee_recipient`) above threshold (or any positive
 * balance when `--sweep-now` is set):
 * - 10% admin USDC -> `treasury`
 * - 90% buyback USDC -> `worker` -> Jupiter / dynamic-vault Raydium CPMM `swap_base_input` (strict `minOut`)
 *   -> `programs/hlo::record_buyback` (90% permanent SPL burn / 10% 24h staker tail-drip).
 */
export async function runHourlyBuyback(args: {
  cfg: Config;
  sweepNow: boolean;
  dryRun: boolean;
}): Promise<SweepReport> {
  const { cfg, sweepNow, dryRun } = args;
  const rpc = createSolanaRpc(cfg.rpcUrl);
  const workerSigner = await loadKeypairSigner(cfg.workerKeypairPath);
  const builderSigner = cfg.builderKeypairPath
    ? await loadKeypairSigner(cfg.builderKeypairPath)
    : undefined;

  return runSweepAndBuyback({
    cfg,
    rpc,
    workerSigner,
    builderSigner,
    sweepNow,
    dryRun,
  });
}

async function main() {
  const flags = parseCliFlags(process.argv.slice(2));
  const cfg = loadConfig(process.env);
  try {
    const report = await runHourlyBuyback({
      cfg,
      sweepNow: flags.sweepNow,
      dryRun: flags.dryRun,
    });
    console.log(
      `cron-buyback cluster=${cfg.cluster} dryRun=${report.dryRun} sweepNow=${flags.sweepNow} adminUsdc=${report.adminUsdcSent} buybackUsdc=${report.buybackUsdcRouted} venue=${report.swapQuote?.venue ?? "none"} hloBought=${report.hloBought} burned=${report.hloBurned} toStakers=${report.hloToStakers} txs=[${report.signatures.join(",")}]`,
    );
  } catch (e) {
    await sendAlert(cfg.alertEnv, `cron-buyback error: ${(e as Error).message}`);
    throw e;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((e) => {
    console.error(`fatal: ${(e as Error).message}`);
    process.exit(1);
  });
}
