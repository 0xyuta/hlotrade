import { sha256 } from "@noble/hashes/sha2.js";
import { hex32ToBytes, type Hash32 } from "./address.js";
import { WEIGHT_SCALE } from "./units.js";

export type SolanaCluster = "mainnet-beta" | "devnet" | "localnet";

/** An active epoch's randomness: the first produced Solana slot at or after epoch end and its 32-byte blockhash. */
export interface EpochSeed {
  epoch: number;
  slot: bigint;
  hash: Hash32;
}

/** @deprecated Legacy alias retained for helper compatibility. */
export interface Seed {
  minute: number;
  block: bigint;
  hash: Hash32;
}

const ODDS: Readonly<Record<SolanaCluster, number>> = {
  "mainnet-beta": 60, // 1-in-60 active epochs
  devnet: 60, // 1-in-60 active epochs
  localnet: 1, // deterministic every-active-epoch pop for local tests
};

export function popOdds(cluster: SolanaCluster): number {
  const o = Object.hasOwn(ODDS, cluster) ? ODDS[cluster] : undefined;
  if (o === undefined) throw new Error(`no vault pop odds for cluster ${cluster}`);
  return o;
}

/** Minimum cumulative loser points (in WEIGHT_SCALE-scaled micro-USDC units) needed to share in a pop. */
export interface PopMinimum {
  fromEpoch: number;
  units: bigint;
}

// 0.10 USDC in loser fee-weight on mainnet-beta; 0 on devnet/localnet so every tester shares in pops.
const MAINNET_POP_MIN = 100_000n * WEIGHT_SCALE;

const MINIMUMS: Readonly<Record<SolanaCluster, PopMinimum>> = {
  "mainnet-beta": { fromEpoch: 0, units: MAINNET_POP_MIN },
  devnet: { fromEpoch: 0, units: 0n },
  localnet: { fromEpoch: 0, units: 0n },
};

export function popMinimum(cluster: SolanaCluster): PopMinimum {
  const m = Object.hasOwn(MINIMUMS, cluster) ? MINIMUMS[cluster] : undefined;
  if (m === undefined) throw new Error(`no vault pop minimum for cluster ${cluster}`);
  return m;
}

export const minimumAt = (rule: PopMinimum, epoch: number): bigint => (epoch >= rule.fromEpoch ? rule.units : 0n);

function u64LeBytes(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`bad epoch ${n}`);
  const buf = new Uint8Array(8);
  let x = BigInt(n);
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return buf;
}

function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = 0; i < bytes.length; i++) out = (out << 8n) | BigInt(bytes[i]);
  return out;
}

/** Active epoch `epoch` pops iff uint256_be(sha256(hash_32bytes || epoch_u64_le)) % odds == 0. */
export function popsAt(hash: Hash32, epoch: number, odds: number): boolean {
  if (!Number.isSafeInteger(odds) || odds < 1) throw new Error(`bad odds ${odds}`);
  const h = hex32ToBytes(hash);
  const e = u64LeBytes(epoch);
  const preimage = new Uint8Array(40);
  preimage.set(h, 0);
  preimage.set(e, 32);
  return bytesToBigIntBE(sha256(preimage)) % BigInt(odds) === 0n;
}
