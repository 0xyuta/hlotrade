import { sha256 } from "@noble/hashes/sha2.js";
import {
  SENTINEL,
  tableCsv,
  type Addr,
  type CheckpointResult,
  type FeeRow,
  type Hash32,
  type RewardsTree,
  type SolanaCluster,
} from "@hlo/calc";

export interface CheckpointFile {
  v: 2;
  cluster: SolanaCluster;
  programId: string;
  throughMinute: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  publishedAt: number;
  /** Canonical CSV of the minutes added by this checkpoint (`minute,user,fee`). */
  table: string;
}

export interface UserEntry {
  entitlement: string;
  fees: string;
  mined: string;
  fromVault: string;
  refined: string;
  /** Points since the last pop, in 1e-6 USDC fee units. */
  points: string;
}

export interface UserFileEntry extends UserEntry {
  proof: Hash32[];
}

export interface UserFile {
  v: 2;
  cluster: SolanaCluster;
  programId: string;
  throughMinute: number;
  refSlot: string;
  root: Hash32;
  totalEntitled: string;
  publishedAt: number;
  vault: { amount: string; pointsTotal: string };
  users: Record<string, UserFileEntry>;
}

export interface PopEntry {
  minute: number;
  slot: string;
  amount: string;
  kept: string;
  recipients: number;
}

export interface LatestFile extends CheckpointFile {
  vault: { amount: string; pointsTotal: string; odds: number; lastPopMinute: number };
  pops: PopEntry[];
}

export const LATEST_PATH = "latest.json";
export const checkpointPath = (m: number) => `checkpoints/${m}.json`;
export const MAX_POPS = 10;

/** Uniform 256-bucket shard (`users/00.json`..`users/ff.json`) derived from sha256(base58 pubkey). */
export function userBucket(user: Addr): string {
  const h = sha256(new TextEncoder().encode(user));
  return h[0].toString(16).padStart(2, "0");
}

export const userFilePath = (user: Addr): string => `users/${userBucket(user)}.json`;

export function buildCheckpointFiles(args: {
  cluster: SolanaCluster;
  programId: string;
  odds: number;
  result: CheckpointResult;
  rows: readonly FeeRow[];
  tree: RewardsTree;
  priorPops: readonly PopEntry[];
  priorLastPopMinute: number;
  publishedAt: number;
}): {
  checkpoint: CheckpointFile;
  latest: LatestFile;
  userFiles: Map<string, UserFile>;
  pops: PopEntry[];
  lastPopMinute: number;
} {
  const { cluster, programId, odds, result, rows, tree, publishedAt } = args;
  const newPops: PopEntry[] = result.pops.map((p) => ({
    minute: p.minute,
    slot: p.block.toString(),
    amount: p.amount.toString(),
    kept: p.kept.toString(),
    recipients: p.recipients,
  }));
  const pops = [...newPops.reverse(), ...args.priorPops].slice(0, MAX_POPS);
  const lastPopMinute =
    newPops.length > 0 ? result.pops[result.pops.length - 1].minute : args.priorLastPopMinute;

  const base: CheckpointFile = {
    v: 2,
    cluster,
    programId,
    throughMinute: result.throughMinute,
    refSlot: result.refBlock.toString(),
    root: tree.root,
    totalEntitled: result.totalEntitled.toString(),
    publishedAt,
    table: tableCsv(rows),
  };

  const latest: LatestFile = {
    ...base,
    vault: {
      amount: result.vault.toString(),
      pointsTotal: result.pointsTotal.toString(),
      odds,
      lastPopMinute,
    },
    pops,
  };

  const buckets = new Map<string, Record<string, UserFileEntry>>();
  const allUsers = new Set<Addr>([...result.totals.keys(), ...result.points.keys(), ...result.entitlements.keys()]);
  for (const user of allUsers) {
    if (user === SENTINEL) continue;
    const t = result.totals.get(user) ?? { fees: 0n, mined: 0n, fromVault: 0n, refined: 0n };
    const ent = result.entitlements.get(user) ?? 0n;
    const pts = result.points.get(user) ?? 0n;
    const proof = ent > 0n ? (tree.proofs.get(user)?.proof ?? []) : [];
    const bucket = userBucket(user);
    let rec = buckets.get(bucket);
    if (!rec) buckets.set(bucket, (rec = {}));
    rec[user] = {
      entitlement: ent.toString(),
      fees: t.fees.toString(),
      mined: t.mined.toString(),
      fromVault: t.fromVault.toString(),
      refined: t.refined.toString(),
      points: pts.toString(),
      proof,
    };
  }

  const userFiles = new Map<string, UserFile>();
  for (const [bucket, users] of buckets) {
    userFiles.set(`users/${bucket}.json`, {
      v: 2,
      cluster,
      programId,
      throughMinute: result.throughMinute,
      refSlot: result.refBlock.toString(),
      root: tree.root,
      totalEntitled: result.totalEntitled.toString(),
      publishedAt,
      vault: {
        amount: result.vault.toString(),
        pointsTotal: result.pointsTotal.toString(),
      },
      users,
    });
  }

  return { checkpoint: base, latest, userFiles, pops, lastPopMinute };
}
