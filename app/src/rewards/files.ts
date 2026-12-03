import { verifyProof, WEIGHT_SCALE, type Addr, type Hash32 } from "@hlo/calc";
import { sha256 } from "@noble/hashes/sha2.js";

export interface PopEntry {
  epoch: number;
  minute: number;
  slot: string;
  amount: string;
  kept: string;
  recipients: number;
}

export interface CheckpointFile {
  v: 2 | 3;
  cluster: string;
  programId: string;
  epoch: number;
  throughMinute: number;
  epochLaunchTime?: number;
  epochSeconds?: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  epochFeesMicroUsdc?: string;
  effectivePriceMicroUsdc?: string;
  eBound?: string;
  vaultBound?: string;
  cumulativeEmissionCap?: string;
  emitted?: string;
  toLosers?: string;
  toVault?: string;
  settledBetCount?: number;
  refundedBetCount?: number;
  publishedAt: number;
  table: string;
}

export interface LatestFile extends CheckpointFile {
  spotPriceMicroUsdc?: string;
  totalBurned?: string;
  totalRefined?: string;
  totalStaked?: string;
  vault: {
    amount: string;
    pointsTotal: string;
    odds: number;
    lastPopEpoch: number;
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
  v: 2 | 3;
  cluster: string;
  programId: string;
  epoch: number;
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

function normalizePop(raw: Record<string, unknown>): PopEntry {
  const idx = Number(raw.epoch ?? raw.minute ?? 0);
  return {
    epoch: idx,
    minute: idx,
    slot: String(raw.slot ?? "0"),
    amount: String(raw.amount ?? "0"),
    kept: String(raw.kept ?? "0"),
    recipients: Number(raw.recipients ?? 0),
  };
}

function normalizeCheckpoint(raw: Record<string, unknown>): CheckpointFile {
  const v = Number(raw.v) === 3 ? 3 : 2;
  const idx = Number(raw.epoch ?? raw.throughMinute ?? 0);
  return {
    v,
    cluster: String(raw.cluster ?? "devnet"),
    programId: String(raw.hloProgramId ?? raw.programId ?? ""),
    epoch: idx,
    throughMinute: idx,
    epochLaunchTime: raw.epochLaunchTime !== undefined ? Number(raw.epochLaunchTime) : undefined,
    epochSeconds: raw.epochSeconds !== undefined ? Number(raw.epochSeconds) : undefined,
    refSlot: String(raw.refSlot ?? "0"),
    root: String(raw.root ?? "0x") as Hash32,
    totalEntitled: String(raw.totalEntitled ?? "0"),
    epochFeesMicroUsdc: raw.epochFeesMicroUsdc !== undefined ? String(raw.epochFeesMicroUsdc) : undefined,
    effectivePriceMicroUsdc: raw.effectivePriceMicroUsdc !== undefined ? String(raw.effectivePriceMicroUsdc) : undefined,
    eBound: raw.eBound !== undefined ? String(raw.eBound) : undefined,
    vaultBound: raw.vaultBound !== undefined ? String(raw.vaultBound) : undefined,
    cumulativeEmissionCap: raw.cumulativeEmissionCap !== undefined ? String(raw.cumulativeEmissionCap) : undefined,
    emitted: raw.emitted !== undefined ? String(raw.emitted) : undefined,
    toLosers: raw.toLosers !== undefined ? String(raw.toLosers) : undefined,
    toVault: raw.toVault !== undefined ? String(raw.toVault) : undefined,
    settledBetCount: raw.settledBetCount !== undefined ? Number(raw.settledBetCount) : undefined,
    refundedBetCount: raw.refundedBetCount !== undefined ? Number(raw.refundedBetCount) : undefined,
    publishedAt: Number(raw.publishedAt ?? 0),
    table: String(raw.table ?? ""),
  };
}

function normalizeLatest(raw: Record<string, unknown>): LatestFile {
  const base = normalizeCheckpoint(raw);
  const vaultRaw = (raw.vault ?? {}) as Record<string, unknown>;
  const lastPop = Number(vaultRaw.lastPopEpoch ?? vaultRaw.lastPopMinute ?? -1);
  const pops = Array.isArray(raw.pops) ? raw.pops.map((p) => normalizePop(p as Record<string, unknown>)) : [];
  return {
    ...base,
    spotPriceMicroUsdc: raw.spotPriceMicroUsdc !== undefined ? String(raw.spotPriceMicroUsdc) : undefined,
    totalBurned: raw.totalBurned !== undefined ? String(raw.totalBurned) : undefined,
    totalRefined: raw.totalRefined !== undefined ? String(raw.totalRefined) : undefined,
    totalStaked: raw.totalStaked !== undefined ? String(raw.totalStaked) : undefined,
    vault: {
      amount: String(vaultRaw.amount ?? "0"),
      pointsTotal: String(vaultRaw.pointsTotal ?? "0"),
      odds: Number(vaultRaw.odds ?? 60),
      lastPopEpoch: lastPop,
      lastPopMinute: lastPop,
    },
    pops,
  };
}

function normalizeUserFile(raw: Record<string, unknown>): UserFile {
  const v = Number(raw.v) === 3 ? 3 : 2;
  const idx = Number(raw.epoch ?? raw.throughMinute ?? 0);
  const vaultRaw = (raw.vault ?? {}) as Record<string, unknown>;
  return {
    v,
    cluster: String(raw.cluster ?? "devnet"),
    programId: String(raw.hloProgramId ?? raw.programId ?? ""),
    epoch: idx,
    throughMinute: idx,
    refSlot: String(raw.refSlot ?? "0"),
    root: String(raw.root ?? "0x") as Hash32,
    totalEntitled: String(raw.totalEntitled ?? "0"),
    publishedAt: Number(raw.publishedAt ?? 0),
    vault: {
      amount: String(vaultRaw.amount ?? "0"),
      pointsTotal: String(vaultRaw.pointsTotal ?? "0"),
    },
    users: (raw.users ?? {}) as Record<string, UserFileEntry>,
  };
}

/** Converts points into displayable micro-USDC (divides by WEIGHT_SCALE on v3 epoch files). */
export function pointsToDisplayMicroUsdc(points: bigint, fileVersion: 2 | 3): bigint {
  return fileVersion === 3 ? points / WEIGHT_SCALE : points;
}

async function fetchJsonOrNull<T>(url: string, fetchFn: typeof fetch = fetch): Promise<T | null> {
  const res = await fetchFn(url, { headers: { accept: "application/json" }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as T;
}

export async function fetchLatestFile(rewardsBase: string, fetchFn: typeof fetch = fetch): Promise<LatestFile | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  const raw = await fetchJsonOrNull<Record<string, unknown>>(`${base}latest.json`, fetchFn);
  return raw ? normalizeLatest(raw) : null;
}

export async function fetchCheckpointFile(
  rewardsBase: string,
  epochOrMinute: number,
  fetchFn: typeof fetch = fetch,
): Promise<CheckpointFile | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  const epochRaw = await fetchJsonOrNull<Record<string, unknown>>(`${base}epochs/${epochOrMinute}.json`, fetchFn);
  if (epochRaw) return normalizeCheckpoint(epochRaw);
  const legacyRaw = await fetchJsonOrNull<Record<string, unknown>>(`${base}checkpoints/${epochOrMinute}.json`, fetchFn);
  return legacyRaw ? normalizeCheckpoint(legacyRaw) : null;
}

/** Fetches up to `count` recent archived epoch files in parallel (newest first). */
export async function fetchRecentEpochFiles(
  rewardsBase: string,
  latestEpoch: number,
  count = 8,
  fetchFn: typeof fetch = fetch,
): Promise<CheckpointFile[]> {
  if (!Number.isInteger(latestEpoch) || latestEpoch < 0) return [];
  const start = Math.max(0, latestEpoch - count + 1);
  const ids: number[] = [];
  for (let e = latestEpoch; e >= start; e--) ids.push(e);
  const results = await Promise.all(ids.map((e) => fetchCheckpointFile(rewardsBase, e, fetchFn).catch(() => null)));
  return results.filter((x): x is CheckpointFile => x !== null);
}

export async function fetchUserEntry(
  rewardsBase: string,
  user: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ file: UserFile; entry: UserFileEntry | null } | null> {
  const base = rewardsBase.endsWith("/") ? rewardsBase : `${rewardsBase}/`;
  const raw = await fetchJsonOrNull<Record<string, unknown>>(`${base}users/${userBucket(user)}.json`, fetchFn);
  if (!raw) return null;
  const file = normalizeUserFile(raw);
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
