export type SolanaCluster = "mainnet-beta" | "devnet" | "localnet";
export type Network = "mainnet" | "testnet";
export type Flavour = "solana" | "devnet" | "dev";

export interface RaydiumPoolAppConfig {
  programId?: string;
  poolState: string;
  ammConfig: string;
  token0Vault: string;
  token1Vault: string;
  token0Mint: string;
  token1Mint: string;
  observationState: string;
  tradeFeeRate: number;
}

export interface AppConfig {
  network: "mainnet" | "testnet";
  cluster: SolanaCluster;
  solanaRpc: string;
  phoenixApi: string;
  phoenixWs: string;
  builder: string;
  builderFeeBps: number;
  programId: string;
  betsProgramId: string;
  hloMint: string;
  usdcMint: string;
  rewardsBase: string;
  jupiterApi: string;
  appOrigin: string;
  popOdds: number;
  withdrawEnabled: boolean;
  raydiumPool?: RaydiumPoolAppConfig;
}

export type ValidateResult =
  | { kind: "empty" }
  | { kind: "ok"; config: AppConfig }
  | { kind: "invalid"; reason: string };

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isHttpUrl(v: unknown): v is string {
  if (typeof v !== "string" || /["'\s]/.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function isWsUrl(v: unknown): v is string {
  if (typeof v !== "string" || /["'\s]/.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "wss:" || u.protocol === "ws:";
  } catch {
    return false;
  }
}

function isHttpUrlOrPath(v: unknown): v is string {
  if (typeof v !== "string" || /["'\s]/.test(v)) return false;
  if (v.startsWith("/")) return v.length > 1;
  return isHttpUrl(v);
}

function isPubkey(v: unknown): v is string {
  return typeof v === "string" && BASE58_RE.test(v);
}

export function validateConfig(raw: unknown): ValidateResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { kind: "invalid", reason: "config must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return { kind: "empty" };

  const cluster = obj.cluster;
  if (cluster !== "mainnet-beta" && cluster !== "devnet" && cluster !== "localnet") {
    return { kind: "invalid", reason: `bad cluster "${String(cluster)}"` };
  }
  if (!isHttpUrl(obj.solanaRpc)) return { kind: "invalid", reason: "solanaRpc must be an http(s) URL" };
  if (!isHttpUrl(obj.phoenixApi)) return { kind: "invalid", reason: "phoenixApi must be an http(s) URL" };
  if (!isWsUrl(obj.phoenixWs)) return { kind: "invalid", reason: "phoenixWs must be a ws(s) URL" };
  if (!isHttpUrlOrPath(obj.rewardsBase) || !obj.rewardsBase.endsWith("/")) {
    return { kind: "invalid", reason: "rewardsBase must be an http(s) URL or /path ending in /" };
  }
  if (!isHttpUrlOrPath(obj.jupiterApi)) return { kind: "invalid", reason: "jupiterApi must be an http(s) URL or /api path" };
  if (!isPubkey(obj.builder)) return { kind: "invalid", reason: "builder must be a valid Solana pubkey" };
  if (!isPubkey(obj.programId)) return { kind: "invalid", reason: "programId must be a valid Solana pubkey" };
  if (!isPubkey(obj.betsProgramId)) return { kind: "invalid", reason: "betsProgramId must be a valid Solana pubkey" };
  if (!isPubkey(obj.hloMint)) return { kind: "invalid", reason: "hloMint must be a valid Solana pubkey" };
  if (!isPubkey(obj.usdcMint)) return { kind: "invalid", reason: "usdcMint must be a valid Solana pubkey" };

  const appOrigin = typeof obj.appOrigin === "string" && isHttpUrl(obj.appOrigin)
    ? obj.appOrigin.replace(/\/$/, "")
    : "https://app.hlotrade.xyz";

  const builderFeeBps = Number(obj.builderFeeBps);
  if (!Number.isInteger(builderFeeBps) || builderFeeBps < 0 || builderFeeBps > 10) {
    return { kind: "invalid", reason: "builderFeeBps must be an integer 0..10" };
  }
  const popOdds = Number(obj.popOdds);
  if (!Number.isInteger(popOdds) || popOdds < 1) {
    return { kind: "invalid", reason: "popOdds must be a positive integer" };
  }
  if (typeof obj.withdrawEnabled !== "boolean") {
    return { kind: "invalid", reason: "withdrawEnabled must be boolean" };
  }

  return {
    kind: "ok",
    config: {
      network: cluster === "mainnet-beta" ? "mainnet" : "testnet",
      cluster,
      solanaRpc: obj.solanaRpc,
      phoenixApi: obj.phoenixApi,
      phoenixWs: obj.phoenixWs,
      builder: obj.builder,
      builderFeeBps,
      programId: obj.programId,
      betsProgramId: obj.betsProgramId,
      hloMint: obj.hloMint,
      usdcMint: obj.usdcMint,
      rewardsBase: obj.rewardsBase,
      jupiterApi: obj.jupiterApi,
      appOrigin,
      popOdds,
      withdrawEnabled: obj.withdrawEnabled,
      raydiumPool: obj.raydiumPool as RaydiumPoolAppConfig | undefined,
    },
  };
}
