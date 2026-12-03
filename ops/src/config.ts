import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { SolanaCluster } from "@hlo/calc";
import { address, createKeyPairSignerFromBytes, type Address, type KeyPairSigner } from "@solana/kit";
import { DEFAULT_BETS_PROGRAM_ID } from "./bets-program.js";
import { DEFAULT_HLO_PROGRAM_ID, USDC_MINT_MAINNET } from "./hlo-program.js";
import type { R2Creds } from "./r2.js";
import type { RaydiumPoolConfig } from "./swap.js";

export type PublishTarget =
  | { kind: "local"; dir: string }
  | { kind: "r2"; creds: R2Creds; prefix: string }
  | { kind: "wrangler"; bucket: string; prefix: string };

export interface Config {
  cluster: SolanaCluster;
  rpcUrl: string;
  wsUrl: string;
  programId: Address;
  betsProgramId: Address;
  usdcMint: Address;
  phoenixApiUrl: string;
  builderAuthority: Address;
  escrowSenderAuthority?: Address;
  treasuryAddress: Address;
  workerKeypairPath: string;
  builderKeypairPath?: string;
  stateDir: string;
  publish: PublishTarget;
  jupiterApiUrl?: string;
  jupiterApiKey?: string;
  raydiumPool?: RaydiumPoolConfig;
  slippageBps: number;
  sweepMinMicroUsdc: bigint;
  minBuyMicroUsdc: bigint;
  pollIntervalMs: number;
  priceSampleIntervalMs: number;
  maxCatchupEpochsPerTick: number;
  sweepIntervalMs: number;
  priorityMicroLamports: bigint;
  alertEnv: Record<string, string | undefined>;
}

export interface CliFlags {
  once: boolean;
  sweepNow: boolean;
  dryRun: boolean;
}

export function parseCliFlags(argv: readonly string[]): CliFlags {
  return {
    once: argv.includes("--once"),
    sweepNow: argv.includes("--sweep-now"),
    dryRun: argv.includes("--dry-run"),
  };
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return path.join(homedir(), p.slice(2));
  return p;
}

function deriveWsUrl(rpcUrl: string): string {
  const u = new URL(rpcUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.toString();
}

function parseCluster(v: string | undefined): SolanaCluster {
  if (!v || v === "mainnet-beta") return "mainnet-beta";
  if (v === "devnet" || v === "localnet") return v;
  throw new Error(`invalid SOLANA_CLUSTER "${v}" (expected mainnet-beta, devnet, or localnet)`);
}

function parsePublish(env: Record<string, string | undefined>, cluster: SolanaCluster): PublishTarget {
  const raw = env.PUBLISH?.trim();
  if (!raw || raw.startsWith("local:")) {
    const dir = raw ? raw.slice("local:".length) : `~/.hlo-solana/published/${cluster}`;
    return { kind: "local", dir: expandHome(dir) };
  }
  if (raw.startsWith("r2:")) {
    const prefix = raw.slice("r2:".length);
    const accountId = env.R2_ACCOUNT_ID?.trim();
    const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
    const bucket = env.R2_BUCKET?.trim() || "hlo-solana";
    if (!accountId || !accessKeyId || !secretAccessKey) {
      throw new Error("PUBLISH=r2:... requires R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY");
    }
    return {
      kind: "r2",
      creds: { accountId, accessKeyId, secretAccessKey, bucket },
      prefix: prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix,
    };
  }
  if (raw.startsWith("wrangler:")) {
    const rest = raw.slice("wrangler:".length);
    const slash = rest.indexOf("/");
    const bucket = (slash === -1 ? rest : rest.slice(0, slash)).trim();
    const prefixRaw = slash === -1 ? "" : rest.slice(slash + 1).trim();
    if (!bucket) throw new Error(`bad PUBLISH wrangler target "${raw}"`);
    return {
      kind: "wrangler",
      bucket,
      prefix: prefixRaw && !prefixRaw.endsWith("/") ? `${prefixRaw}/` : prefixRaw,
    };
  }
  throw new Error(`bad PUBLISH target "${raw}" (use local:<dir>, r2:<prefix>, or wrangler:<bucket>/<prefix>)`);
}

function parseRaydiumPool(env: Record<string, string | undefined>): RaydiumPoolConfig | undefined {
  const poolState = env.RAYDIUM_POOL_ID?.trim();
  if (!poolState) return undefined;
  const ammConfig = env.RAYDIUM_AMM_CONFIG?.trim();
  const token0Vault = env.RAYDIUM_TOKEN_0_VAULT?.trim();
  const token1Vault = env.RAYDIUM_TOKEN_1_VAULT?.trim();
  const token0Mint = env.RAYDIUM_TOKEN_0_MINT?.trim();
  const token1Mint = env.RAYDIUM_TOKEN_1_MINT?.trim();
  const observationState = env.RAYDIUM_OBSERVATION_STATE?.trim();
  if (!ammConfig || !token0Vault || !token1Vault || !token0Mint || !token1Mint || !observationState) {
    throw new Error(
      "RAYDIUM_POOL_ID requires RAYDIUM_AMM_CONFIG, RAYDIUM_TOKEN_0_VAULT, RAYDIUM_TOKEN_1_VAULT, RAYDIUM_TOKEN_0_MINT, RAYDIUM_TOKEN_1_MINT, RAYDIUM_OBSERVATION_STATE",
    );
  }
  return {
    programId: env.RAYDIUM_PROGRAM_ID?.trim() ? address(env.RAYDIUM_PROGRAM_ID.trim()) : undefined,
    poolState: address(poolState),
    ammConfig: address(ammConfig),
    token0Vault: address(token0Vault),
    token1Vault: address(token1Vault),
    token0Mint: address(token0Mint),
    token1Mint: address(token1Mint),
    observationState: address(observationState),
    tradeFeeRate: BigInt(env.RAYDIUM_TRADE_FEE_RATE?.trim() || "2500"),
  };
}

function usdToMicroUsdc(v: string | undefined, fallbackUsd: number): bigint {
  const n = Number(v ?? fallbackUsd);
  if (!Number.isFinite(n) || n < 0) throw new Error(`bad USD threshold "${v}"`);
  return BigInt(Math.round(n * 1_000_000));
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const cluster = parseCluster(env.SOLANA_CLUSTER?.trim());
  const rpcUrl = env.SOLANA_RPC_URL?.trim();
  if (!rpcUrl) throw new Error("SOLANA_RPC_URL is required");
  const wsUrl = env.SOLANA_WS_URL?.trim() || deriveWsUrl(rpcUrl);
  const programId = address(env.HLO_PROGRAM_ID?.trim() || DEFAULT_HLO_PROGRAM_ID);
  const betsProgramId = address(env.BETS_PROGRAM_ID?.trim() || DEFAULT_BETS_PROGRAM_ID);
  const usdcMint = address(env.USDC_MINT?.trim() || USDC_MINT_MAINNET);
  const builderAuthorityRaw = env.BUILDER_AUTHORITY?.trim();
  const treasuryRaw = env.TREASURY_ADDRESS?.trim();
  const workerKeypairRaw = env.WORKER_KEYPAIR_PATH?.trim();
  if (!builderAuthorityRaw) throw new Error("BUILDER_AUTHORITY is required");
  if (!treasuryRaw) throw new Error("TREASURY_ADDRESS is required");
  if (!workerKeypairRaw) throw new Error("WORKER_KEYPAIR_PATH is required");

  const defaultStateDir = `~/.hlo-solana/state/${cluster}-bets`;
  const stateDir = expandHome(env.STATE_DIR?.trim() || defaultStateDir);

  const slippageBps = Number(env.SLIPPAGE_BPS?.trim() || "100");
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5_000) {
    throw new Error(`SLIPPAGE_BPS must be 1..5000, got ${slippageBps}`);
  }

  const defaultPriceInterval = cluster === "mainnet-beta" ? "300000" : "60000";

  return {
    cluster,
    rpcUrl,
    wsUrl,
    programId,
    betsProgramId,
    usdcMint,
    phoenixApiUrl: env.PHOENIX_API_URL?.trim() || "https://perp-api.phoenix.trade",
    builderAuthority: address(builderAuthorityRaw),
    escrowSenderAuthority: env.PHOENIX_ESCROW_SENDER?.trim()
      ? address(env.PHOENIX_ESCROW_SENDER.trim())
      : undefined,
    treasuryAddress: address(treasuryRaw),
    workerKeypairPath: expandHome(workerKeypairRaw),
    builderKeypairPath: env.BUILDER_KEYPAIR_PATH?.trim() ? expandHome(env.BUILDER_KEYPAIR_PATH.trim()) : undefined,
    stateDir,
    publish: parsePublish(env, cluster),
    jupiterApiUrl:
      env.JUPITER_API_URL !== undefined
        ? env.JUPITER_API_URL.trim() || undefined
        : cluster === "mainnet-beta"
          ? "https://api.jup.ag/swap/v1"
          : undefined,
    jupiterApiKey: env.JUPITER_API_KEY?.trim() || undefined,
    raydiumPool: parseRaydiumPool(env),
    slippageBps,
    sweepMinMicroUsdc: usdToMicroUsdc(env.SWEEP_MIN_USD, 5),
    minBuyMicroUsdc: usdToMicroUsdc(env.MIN_BUY_USD, 1),
    pollIntervalMs: Number(env.POLL_INTERVAL_MS?.trim() || "10000"),
    priceSampleIntervalMs: Number(env.PRICE_SAMPLE_INTERVAL_MS?.trim() || defaultPriceInterval),
    maxCatchupEpochsPerTick: Math.max(1, Number(env.MAX_CATCHUP_EPOCHS_PER_TICK?.trim() || "8")),
    sweepIntervalMs: Number(env.SWEEP_INTERVAL_MS?.trim() || "3600000"),
    priorityMicroLamports: BigInt(env.PRIORITY_MICROLAMPORTS?.trim() || "10000"),
    alertEnv: {
      ALERT_WEBHOOK_URL: env.ALERT_WEBHOOK_URL,
      TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID,
    },
  };
}

/** Loads a Solana keypair JSON file from outside the repo without ever logging secret material. */
export async function loadKeypairSigner(filePath: string): Promise<KeyPairSigner> {
  const expanded = expandHome(filePath);
  let bytes: Uint8Array;
  try {
    const arr = JSON.parse(readFileSync(expanded, "utf8")) as unknown;
    if (!Array.isArray(arr) || arr.length !== 64) {
      throw new Error("expected 64-byte Solana keypair JSON array");
    }
    bytes = new Uint8Array(arr);
  } catch (e) {
    throw new Error(`failed to load keypair from ${path.basename(expanded)}: ${(e as Error).message}`);
  }
  return createKeyPairSignerFromBytes(bytes);
}
