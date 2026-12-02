import { verifyProof, type Addr, type Hash32 } from "@hlo/calc";
import { sha256 } from "@noble/hashes/sha2.js";

export interface PopEntry {
  minute: number;
  slot: string;
  amount: string;
  kept: string;
  recipients: number;
}

export interface CheckpointFile {
  v: 2;
  cluster: string;
  programId: string;
  throughMinute: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  publishedAt: number;
  table: string;
}

export interface LatestFile extends CheckpointFile {
  vault: {
    amount: string;
    pointsTotal: string;
    odds: number;
    lastPopMinute: number;
  };
  pops: PopEntry[];
}

export interface UserFileEntry {
  entitlement: string;
  fees: string;
  mined: string;
  fromVault: string;
  refined: string;
  points: string;
  proof: Hash32[];
}

export interface UserFile {
  v: 2;
  cluster: string;
  programId: string;
  throughMinute: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  publishedAt: number;
  vault: { amount: string; pointsTotal: string };
  users: Record<string, UserFileEntry>;
}

/** 256-bucket shard matching `ops/src/checkpoint-files.ts::userBucket` 1:1. */
export function userBucket(user: string): string {
  const h = sha256(new TextEncoder().encode(user));
  return h[0].toString(16).padStart(2, "0");
}

async function fetchJsonOrNull<T>(url: string, fetchFn: typeof fetch = fetch): Promise<T | null> {
  const res = await fetchFn(url, { headers: { accept: "application/json" }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as T;
}

export async function fetchLatestFile(rewardsBase: string, fetchFn: typeof fetch = fetch): Promise<LatestFile | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  return fetchJsonOrNull<LatestFile>(`${base}latest.json`, fetchFn);
}

export async function fetchCheckpointFile(
  rewardsBase: string,
  minute: number,
  fetchFn: typeof fetch = fetch,
): Promise<CheckpointFile | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  return fetchJsonOrNull<CheckpointFile>(`${base}checkpoints/${minute}.json`, fetchFn);
}

export async function fetchUserEntry(
  rewardsBase: string,
  user: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ file: UserFile; entry: UserFileEntry | null } | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  const file = await fetchJsonOrNull<UserFile>(`${base}users/${userBucket(user)}.json`, fetchFn);
  if (!file) return null;
  return { file, entry: file.users[user] ?? null };
}

/** Client-side SHA-256 Merkle proof verification against on-chain `GlobalConfig.latestRoot`. */
export function verifyUserProof(onChainRoot: Hash32, user: string, entry: UserFileEntry): boolean {
  try {
    const entitlement = BigInt(entry.entitlement);
    if (entitlement <= 0n) return false;
    return verifyProof(onChainRoot, user as Addr, entitlement, entry.proof);
  } catch {
    return false;
  }
}
