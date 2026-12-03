import { createPhoenixClient } from "@ellipsis-labs/rise";
import type { createSolanaRpc, Address } from "@solana/kit";
import type { Store } from "./store.js";
import { fetchRaydiumHloPriceMicroUsdc, type RaydiumPoolConfig } from "./swap.js";

export interface MarkPricePoint {
  tsSec: number;
  price1e6: bigint;
}

export interface PhoenixPriceFeed {
  poll(nowSec?: number): Promise<number>;
  getSettlementPrice(symbol: string, expiryTimeSec: number, nowSec: number): MarkPricePoint | null;
  latestPrice(symbol: string): MarkPricePoint | null;
  dispose(): void;
}

/** Normalizes symbols like `"SOL-PERP"`, `"sol-perp"`, `"SOL"` -> `"SOL"`. */
export function normalizeMarketSymbol(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/-PERP$/i, "")
    .replace(/\/USD[C]?$/i, "");
}

const MAX_RING_AGE_SECS = 2 * 3_600; // 2 hours of 10s snapshots = ~720 entries/market
const MAX_LIVE_STALE_SECS = 60;

/**
 * Maintains a rolling in-memory ring buffer of live Phoenix Mark Prices (`perp-api.phoenix.trade`)
 * for all 115 markets so Mode A bets settle deterministically on the earliest mark price at or
 * after `expiry_time` (`expiry_time <= price_ts <= now + 30`).
 */
export class PhoenixMarkPriceBuffer implements PhoenixPriceFeed {
  private readonly ring = new Map<string, MarkPricePoint[]>();
  private readonly fetcher: () => Promise<Map<string, MarkPricePoint>>;
  private readonly cleanup?: () => void;

  constructor(opts: {
    phoenixApiUrl?: string;
    rpcUrl?: string;
    fetcher?: () => Promise<Map<string, MarkPricePoint>>;
  }) {
    if (opts.fetcher) {
      this.fetcher = opts.fetcher;
    } else {
      const client = createPhoenixClient({
        apiUrl: opts.phoenixApiUrl ?? "https://perp-api.phoenix.trade",
        rpcUrl: opts.rpcUrl ?? "https://api.devnet.solana.com",
        exchangeMetadata: { stream: false },
      });
      this.cleanup = () => client.dispose();
      this.fetcher = async () => {
        const res = await client.api.markets().getLatestMarketsStats();
        const list = Array.isArray(res.markets) ? res.markets : Object.values(res.markets ?? {});
        const out = new Map<string, MarkPricePoint>();
        const fallbackNow = Math.floor(Date.now() / 1000);
        for (const item of list as Record<string, unknown>[]) {
          const sym = typeof item.symbol === "string" ? normalizeMarketSymbol(item.symbol) : "";
          const rawPx = Number(item.mark_price ?? item.oracle_price ?? 0);
          if (!sym || !Number.isFinite(rawPx) || rawPx <= 0) continue;
          const tsMs = Number(item.timestamp_ms ?? 0);
          const tsSec = Number.isFinite(tsMs) && tsMs > 0 ? Math.floor(tsMs / 1000) : fallbackNow;
          const price1e6 = BigInt(Math.round(rawPx * 1_000_000));
          if (price1e6 > 0n) out.set(sym, { tsSec, price1e6 });
        }
        return out;
      };
    }
  }

  record(symbol: string, point: MarkPricePoint, nowSec = point.tsSec): void {
    const key = normalizeMarketSymbol(symbol);
    let arr = this.ring.get(key);
    if (!arr) this.ring.set(key, (arr = []));
    const last = arr[arr.length - 1];
    if (!last || point.tsSec > last.tsSec) {
      arr.push(point);
    } else if (point.tsSec === last.tsSec) {
      arr[arr.length - 1] = point;
    }
    const cutoff = nowSec - MAX_RING_AGE_SECS;
    while (arr.length > 1 && arr[0].tsSec < cutoff) arr.shift();
  }

  async poll(nowSec = Math.floor(Date.now() / 1000)): Promise<number> {
    const map = await this.fetcher();
    for (const [sym, pt] of map) {
      this.record(sym, pt, nowSec);
    }
    return map.size;
  }

  latestPrice(symbol: string): MarkPricePoint | null {
    const arr = this.ring.get(normalizeMarketSymbol(symbol));
    return arr && arr.length > 0 ? arr[arr.length - 1] : null;
  }

  /**
   * Finds the earliest mark price sample with `expiryTimeSec <= tsSec <= nowSec + 30`.
   * If a worker restarted after expiry and only holds a fresh live sample (within 60s of `nowSec`),
   * clamps `tsSec` into `[expiryTimeSec, nowSec]` so expired Mode A bets still settle cleanly.
   */
  getSettlementPrice(symbol: string, expiryTimeSec: number, nowSec: number): MarkPricePoint | null {
    if (nowSec < expiryTimeSec) return null;
    const arr = this.ring.get(normalizeMarketSymbol(symbol));
    if (!arr || arr.length === 0) return null;

    // 1. Exact ring-buffer hit: earliest snapshot at or after expiry within valid skew window
    for (const pt of arr) {
      if (pt.tsSec >= expiryTimeSec && pt.tsSec <= nowSec + 30) {
        return pt;
      }
    }

    // 2. Fallback to freshest live snapshot if close to nowSec (e.g., slight clock lag or restart)
    const latest = arr[arr.length - 1];
    if (Math.abs(nowSec - latest.tsSec) <= MAX_LIVE_STALE_SECS) {
      const clampedTs = Math.min(nowSec, Math.max(expiryTimeSec, latest.tsSec));
      return { tsSec: clampedTs, price1e6: latest.price1e6 };
    }
    return null;
  }

  dispose(): void {
    this.cleanup?.();
  }
}

export interface HloPriceSample {
  ts: number;
  priceMicroUsdc: string;
}

const MAX_PRICE_SAMPLES = 4_000;

/** Computes the exact integer median of non-empty bigint values. */
export function medianBigInt(values: readonly bigint[]): bigint {
  if (values.length === 0) throw new Error("medianBigInt requires at least 1 value");
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2n;
}

/**
 * Samples the live HLO / USDC Raydium CPMM pool dynamically by mint every 60s (Devnet) / 5m (prod)
 * and computes the median epoch price P (clamped >= P_min) for Model A Smooth epoch checkpoints.
 */
export class EpochPriceSampler {
  private samples: HloPriceSample[];
  private lastSampleAtMs = 0;

  constructor(private readonly store: Store) {
    this.samples = store.readJson<HloPriceSample[]>("price-samples", []);
    if (this.samples.length > 0) {
      this.lastSampleAtMs = this.samples[this.samples.length - 1].ts * 1000;
    }
  }

  latestPriceMicroUsdc(): bigint | null {
    if (this.samples.length === 0) return null;
    return BigInt(this.samples[this.samples.length - 1].priceMicroUsdc);
  }

  recordSample(tsSec: number, priceMicroUsdc: bigint): void {
    if (priceMicroUsdc <= 0n) return;
    this.samples.push({ ts: tsSec, priceMicroUsdc: priceMicroUsdc.toString() });
    if (this.samples.length > MAX_PRICE_SAMPLES) {
      this.samples = this.samples.slice(-MAX_PRICE_SAMPLES);
    }
    this.lastSampleAtMs = tsSec * 1000;
    this.store.writeJson("price-samples", this.samples);
  }

  async maybeSample(args: {
    rpc: ReturnType<typeof createSolanaRpc>;
    pool?: RaydiumPoolConfig;
    usdcMint: Address;
    hloMint: Address;
    intervalMs: number;
    force?: boolean;
    nowMs?: number;
  }): Promise<bigint | null> {
    if (!args.pool) return this.latestPriceMicroUsdc();
    const nowMs = args.nowMs ?? Date.now();
    if (!args.force && nowMs - this.lastSampleAtMs < args.intervalMs) {
      return this.latestPriceMicroUsdc();
    }
    const spot = await fetchRaydiumHloPriceMicroUsdc({
      rpc: args.rpc,
      pool: args.pool,
      usdcMint: args.usdcMint,
      hloMint: args.hloMint,
    });
    this.recordSample(Math.floor(nowMs / 1000), spot.priceMicroUsdc);
    return spot.priceMicroUsdc;
  }

  /**
   * Returns the median sampled HLO price inside `[epochStartSec, epochEndSec]`, falling back to
   * the nearest/latest live sample or `pMinMicroUsdc`, strictly clamped `>= pMinMicroUsdc`.
   */
  medianPriceForEpoch(args: {
    epochStartSec: number;
    epochEndSec: number;
    pMinMicroUsdc: bigint;
    fallbackPriceMicroUsdc?: bigint | null;
  }): bigint {
    const inWindow = this.samples
      .filter((s) => s.ts >= args.epochStartSec && s.ts <= args.epochEndSec)
      .map((s) => BigInt(s.priceMicroUsdc));
    let raw: bigint;
    if (inWindow.length > 0) {
      raw = medianBigInt(inWindow);
    } else if (args.fallbackPriceMicroUsdc && args.fallbackPriceMicroUsdc > 0n) {
      raw = args.fallbackPriceMicroUsdc;
    } else {
      raw = this.latestPriceMicroUsdc() ?? args.pMinMicroUsdc;
    }
    return raw > args.pMinMicroUsdc ? raw : args.pMinMicroUsdc;
  }
}
