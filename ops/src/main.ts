import { runBetWorkerDaemon } from "./bet-worker.js";
import { loadConfig, parseCliFlags } from "./config.js";
import { runHourlyBuyback } from "./cron-buyback.js";

async function main() {
  const argv = process.argv.slice(2);
  const flags = parseCliFlags(argv);
  if (flags.sweepNow) {
    const cfg = loadConfig(process.env);
    const report = await runHourlyBuyback({ cfg, sweepNow: true, dryRun: flags.dryRun });
    console.log(
      `sweep-now cluster=${cfg.cluster} dryRun=${report.dryRun} adminUsdc=${report.adminUsdcSent} buybackUsdc=${report.buybackUsdcRouted} venue=${report.swapQuote?.venue ?? "none"} hloBought=${report.hloBought} burned=${report.hloBurned} toStakers=${report.hloToStakers} txs=[${report.signatures.join(",")}]`,
    );
    return;
  }
  await runBetWorkerDaemon(argv);
}

main().catch((e) => {
  console.error(`fatal: ${(e as Error).message}`);
  process.exit(1);
});
