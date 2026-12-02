#!/usr/bin/env node
/**
 * Minimal HLO Solana bot example using @ellipsis-labs/rise + Phoenix Flight.
 *
 * Prerequisites:
 *   npm install @ellipsis-labs/rise @solana/kit
 *
 * Environment variables (never commit keys):
 *   SOLANA_RPC_URL      — Solana Mainnet-Beta RPC URL (e.g. Helius / OrbitFlare)
 *   SOLANA_KEYPAIR_PATH — Path to a local Solana JSON keypair file (64-byte array)
 *   MARKET_SYMBOL       — Phoenix Perps market symbol (default: SOL-PERP)
 *   ORDER_SIDE          — "bid" (long) or "ask" (short), default: "bid"
 *   BASE_UNITS          — Order size in base units (default: "0.1")
 *   DRY_RUN             — Set "1" to build & inspect the Flight instruction without sending
 */
import { readFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { createPhoenixClient, Side } from "@ellipsis-labs/rise";

const PHOENIX_API = "https://perp-api.phoenix.trade";
const HLO_BUILDER = "J4neU4GrwodjRAaLkrpct4kmmjCAU29rYG3Dc2prPGdE";
const COMPUTE_BUDGET_PROGRAM_ID = address("ComputeBudget111111111111111111111111111111");

function setComputeUnitLimitIx(units) {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data };
}

function setComputeUnitPriceIx(microLamports) {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data };
}

async function main() {
  const rpcUrl = process.env.SOLANA_RPC_URL;
  const keyPath = process.env.SOLANA_KEYPAIR_PATH;
  if (!rpcUrl || !keyPath) {
    console.error("Set SOLANA_RPC_URL and SOLANA_KEYPAIR_PATH before running.");
    process.exit(1);
  }

  const secret = new Uint8Array(JSON.parse(readFileSync(keyPath, "utf8")));
  const signer = await createKeyPairSignerFromBytes(secret);
  const rpc = createSolanaRpc(rpcUrl);

  const symbol = (process.env.MARKET_SYMBOL ?? "SOL-PERP").toUpperCase();
  const side = (process.env.ORDER_SIDE ?? "bid").toLowerCase() === "ask" ? Side.Ask : Side.Bid;
  const baseUnits = process.env.BASE_UNITS ?? "0.1";

  const client = createPhoenixClient({
    apiUrl: PHOENIX_API,
    rpcUrl,
    flight: { builderAuthority: HLO_BUILDER },
  });

  try {
    await client.exchange.ready();
    console.log(`Wallet: ${signer.address} | Market: ${symbol} | Side: ${side === Side.Bid ? "bid" : "ask"} | Size: ${baseUnits}`);

    const orderPacket = await client.orderPackets.buildMarketOrderPacket({
      symbol,
      side,
      baseUnits,
    });
    const orderIx = await client.ixs.buildPlaceMarketOrder({
      authority: signer.address,
      symbol,
      orderPacket,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });

    if (process.env.DRY_RUN === "1") {
      console.log(`DRY_RUN=1 — built Flight instruction for program ${orderIx.programAddress}. Not broadcasting.`);
      return;
    }

    const ixs = [setComputeUnitLimitIx(450_000), setComputeUnitPriceIx(15_000), orderIx];
    const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayerSigner(signer, tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => appendTransactionMessageInstructions(ixs, tx),
    );
    const signed = await signTransactionMessageWithSigners(msg);
    const wire = getBase64EncodedWireTransaction(signed);
    const sig = getSignatureFromTransaction(signed);
    await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
    console.log(`Sent: https://solscan.io/tx/${sig}`);
  } finally {
    client.dispose();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
