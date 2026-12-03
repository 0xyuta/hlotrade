/** The parts of Cloudflare's Workers runtime this Worker uses (bindings from wrangler.jsonc). Tests pass fakes. */
export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface R2ObjectBodyLike {
  body: ReadableStream | null;
  text?(): Promise<string>;
  httpMetadata?: {
    contentType?: string;
    contentEncoding?: string;
    cacheControl?: string;
  };
}

/** R2 bucket binding for published Solana checkpoints & bets (`hlo-solana`). */
export interface RegistryBucket {
  head(key: string): Promise<object | null>;
  get?(key: string): Promise<R2ObjectBodyLike | null>;
  put(key: string, value: string, options: { onlyIf?: Headers; httpMetadata: { contentType: string } }): Promise<object | null>;
}

export interface Env {
  ASSETS: AssetsFetcher;
  REGISTRY: RegistryBucket;
  /** "devnet" or "solana" (wrangler.jsonc vars). */
  HLO_NETWORK?: string;
  /** Server-side Jupiter Portal API key (set via `wrangler secret put JUPITER_API_KEY`). Never exposed to browser. */
  JUPITER_API_KEY?: string;
  /** Optional upstream override; defaults to https://api.jup.ag/swap/v1. */
  JUPITER_API_URL?: string;
  /** Strictly Devnet-only JSON keypair secret for 1-click test-USDC faucet (`wrangler secret put DEVNET_FAUCET_KEY`). */
  DEVNET_FAUCET_KEY?: string;
  /** Devnet test-USDC SPL mint address. */
  DEVNET_USDC_MINT?: string;
  /** Optional Devnet RPC URL override; falls back to https://api.devnet.solana.com. */
  DEVNET_RPC_URL?: string;
  /** Devnet programs/bets address for Solana Actions v2 (Blinks) & OG meta fallback. */
  DEVNET_BETS_PROGRAM_ID?: string;
  /** Canonical public HTTPS origin (`https://app.hlotrade.xyz`). */
  PUBLIC_ORIGIN?: string;
}

/** request.cf fields the country block reads (ISO 3166-1 country, ISO 3166-2 subdivision code without the country). */
export interface Cf {
  country?: string | null;
  regionCode?: string | null;
}
