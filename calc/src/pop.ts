import { sha256 } from "@noble/hashes/sha2.js";
import { hex32ToBytes, type Hash32 } from "./address.js";

export type SolanaCluster = "mainnet-beta" | "devnet" | "localnet";

/** A minute's randomness: the first Solana slot at or after the minute's end, and its 32-byte blockhash (0x hex). */
export interface Seed {
  minute: number;
  block: bigint; // Solana slot
  hash: Hash32;
}

const ODDS: Readonly<Record<SolanaCluster, number>> = {
  "mainnet-beta": 60, // 1-in-60 minutes (~hourly) for the hackathon
  devnet: 60,
  localnet: 1, // deterministic every-minute pops for local tests
};

export function popOdds(cluster: SolanaCluster): number {
  const o = Object.hasOwn(ODDS, cluster) ? ODDS[cluster] : undefined;
  if (o === undefined) throw new Error(`no vault pop odds for cluster ${cluster}`);
  return o;
}

/** Minimum cumulative points (in 1e-6 USDC fee units) needed to share in a pop from `fromMinute` on. */
export interface PopMinimum {
  fromMinute: number;
  units: bigint;
}

// 0.10 USDC in builder fees (= $200 volume at 5 bps) on mainnet-beta; 0 on devnet/localnet.
const MAINNET_POP_MIN = 100_000n;

const MINIMUMS: Readonly<Record<SolanaCluster, PopMinimum>> = {
  "mainnet-beta": { fromMinute: 0, units: MAINNET_POP_MIN },
  devnet: { fromMinute: 0, units: 0n },
  localnet: { fromMinute: 0, units: 0n },
};

export function popMinimum(cluster: SolanaCluster): PopMinimum {
  const m = Object.hasOwn(MINIMUMS, cluster) ? MINIMUMS[cluster] : undefined;
  if (m === undefined) throw new Error(`no vault pop minimum for cluster ${cluster}`);
  return m;
}

export const minimumAt = (rule: PopMinimum, minute: number): bigint => (minute >= rule.fromMinute ? rule.units : 0n);

/** From launch on Solana, a minute nobody trades mines 0 trader HLO (vault still gains 0.1 HLO). */
const QUIET_FROM: Readonly<Record<SolanaCluster, number | null>> = {
  "mainnet-beta": 0,
  devnet: 0,
  localnet: 0,
};

export function quietMinuteFrom(cluster: SolanaCluster): number | null {
  if (!Object.hasOwn(QUIET_FROM, cluster)) throw new Error(`no quiet-minute rule for cluster ${cluster}`);
  return QUIET_FROM[cluster];
}

function u64LeBytes(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`bad minute ${n}`);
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

/** Minute m pops iff uint256_be(sha256(hash_32bytes || minute_u64_le)) % odds == 0. */
export function popsAt(hash: Hash32, minute: number, odds: number): boolean {
  if (!Number.isSafeInteger(odds) || odds < 1) throw new Error(`bad odds ${odds}`);
  const h = hex32ToBytes(hash);
  const m = u64LeBytes(minute);
  const preimage = new Uint8Array(40);
  preimage.set(h, 0);
  preimage.set(m, 32);
  return bytesToBigIntBE(sha256(preimage)) % BigInt(odds) === 0n;
}
