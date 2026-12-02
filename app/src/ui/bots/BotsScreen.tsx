import { useState } from "react";
import { useConfig } from "../../config/context";
import { solscanUrl } from "../../solana/hloProgram";

export function BotsScreen() {
  const cfg = useConfig();
  const [copied, setCopied] = useState(false);

  const snippet = `import { createPhoenixClient, Side } from "@ellipsis-labs/rise";

const HLO_BUILDER = "${cfg.builder}";

const client = createPhoenixClient({
  apiUrl: "${cfg.phoenixApi}",
  rpcUrl: process.env.SOLANA_RPC_URL,
  flight: { builderAuthority: HLO_BUILDER },
});

await client.exchange.ready();
const orderPacket = await client.orderPackets.buildMarketOrderPacket({
  symbol: "SOL-PERP",
  side: Side.Bid,
  baseUnits: "0.1",
});
// Prepend SetComputeUnitLimit(450_000) + priority fee before sending:
const ix = await client.ixs.buildPlaceMarketOrder({
  authority: myWalletAddress,
  symbol: "SOL-PERP",
  orderPacket,
  traderPdaIndex: 0,
  traderSubaccountIndex: 0,
});`;

  function copyBuilder() {
    void navigator.clipboard?.writeText(cfg.builder);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <>
      <section className="card">
        <h2 className="card-h">Mine with your own Solana bot</h2>
        <p className="card-sub">
          Any Solana wallet or bot that routes Phoenix Perps orders through Phoenix Flight with HLO&apos;s builder address is counted automatically toward per-minute HLO rewards and the rolling vault.
        </p>

        <div className="token-ca">
          <span className="muted small">HLO Flight Builder</span>
          <span className="token-ca-addr">{cfg.builder}</span>
          <div className="token-ca-actions">
            <button type="button" className="btn small" onClick={copyBuilder}>
              {copied ? "Copied" : "Copy"}
            </button>
            <a className="btn small" href={solscanUrl(cfg.cluster, "account", cfg.builder)} target="_blank" rel="noreferrer">
              Solscan
            </a>
            <a className="btn small primary" href="/bots/hlo-bot.mjs" download="hlo-bot.mjs">
              Download sample bot
            </a>
          </div>
        </div>

        <ol className="bot-steps">
          <li>
            <strong>Onboard your Solana trader wallet on Phoenix Perps</strong>
            <p className="muted small">
              Fund your wallet with SOL for transaction fees and native USDC for collateral, then register once via <code>/v1/exchange/build-register-ixs</code> and deposit USDC.
            </p>
          </li>
          <li>
            <strong>Initialize <code>@ellipsis-labs/rise</code> with HLO&apos;s Flight builder</strong>
            <p className="muted small">
              Pass <code>flight: &#123; builderAuthority: &quot;{cfg.builder}&quot; &#125;</code> to <code>createPhoenixClient</code>. Prepend <code>SetComputeUnitLimit(450_000)</code> and a priority fee so Flight orders land reliably.
            </p>
          </li>
          <li>
            <strong>Claim rewards on-chain at any time</strong>
            <p className="muted small">
              The HLO indexer watches Flight fee events for every fill, publishes verifiable SHA-256 Merkle proofs each checkpoint, and credits your Solana wallet on the Rewards screen.
            </p>
          </li>
        </ol>
      </section>

      <section className="card">
        <h3 className="card-h">Quickstart snippet (@ellipsis-labs/rise + Flight)</h3>
        <pre className="code-block">{snippet}</pre>
      </section>

      <section className="card">
        <h3 className="card-h">Bot notes</h3>
        <ul className="bot-rules muted small">
          <li>Market orders and crossing/resting limit orders routed through Flight count toward per-minute rewards and rolling vault points.</li>
          <li>Post-only orders bypass Flight and are not counted.</li>
          <li>Never commit or share your Solana keypair file—load it from an environment path outside your repo.</li>
        </ul>
      </section>
    </>
  );
}
