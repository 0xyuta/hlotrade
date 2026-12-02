import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex32, decodePubkey, hex32ToBytes, SENTINEL, type Addr, type Hash32 } from "./address.js";

/** Domain separation prefixes matching programs/hlo/src/merkle.rs 1:1. */
export const LEAF_PREFIX = 0x00;
export const NODE_PREFIX = 0x01;
export const MAX_PROOF_DEPTH = 32;
const U64_MAX = (1n << 64n) - 1n;

export { SENTINEL };

function u64LeBytes(v: bigint): Uint8Array {
  if (v < 0n || v > U64_MAX) throw new Error(`entitlement ${v} out of u64 range`);
  const buf = new Uint8Array(8);
  let x = v;
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return buf;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** Leaf hash: sha256(0x00 || user_pubkey_32 || entitlement_u64_le_8). */
export function hashLeafBytes(user: Addr, entitlement: bigint): Uint8Array {
  const pub = decodePubkey(user);
  const ent = u64LeBytes(entitlement);
  const preimage = new Uint8Array(1 + 32 + 8);
  preimage[0] = LEAF_PREFIX;
  preimage.set(pub, 1);
  preimage.set(ent, 33);
  return sha256(preimage);
}

/** Internal node hash: sha256(0x01 || min(a, b) || max(a, b)). */
export function hashPairBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const preimage = new Uint8Array(1 + 32 + 32);
  preimage[0] = NODE_PREFIX;
  if (compareBytes(a, b) <= 0) {
    preimage.set(a, 1);
    preimage.set(b, 33);
  } else {
    preimage.set(b, 1);
    preimage.set(a, 33);
  }
  return sha256(preimage);
}

export interface RewardsTree {
  root: Hash32;
  leaves: number;
  /** Every leaf's proof, computed once on first read (no whole-tree dump). */
  readonly proofs: Map<Addr, { entitlement: bigint; proof: Hash32[] }>;
}

/**
 * Builds a deterministic domain-separated SHA-256 Merkle tree matching `programs/hlo/src/merkle.rs`.
 * Always includes the sentinel leaf `(SENTINEL, 0n)` so empty checkpoints still have a non-zero root.
 */
export function buildTree(entitlements: ReadonlyMap<Addr, bigint>): RewardsTree {
  const entries: [Addr, bigint][] = [[SENTINEL, 0n]];
  for (const [u, e] of [...entitlements].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (e > 0n && u !== SENTINEL) {
      decodePubkey(u); // validate canonical base58
      entries.push([u, e]);
    }
  }

  // Sort leaves deterministically by their 32-byte leaf hash so insertion order never matters.
  const leafNodes = entries
    .map(([user, entitlement]) => ({
      user,
      entitlement,
      hash: hashLeafBytes(user, entitlement),
    }))
    .sort((a, b) => compareBytes(a.hash, b.hash));

  // Build layers bottom-up; an odd trailing node promotes directly to the next layer.
  const layers: Uint8Array[][] = [leafNodes.map((n) => n.hash)];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next: Uint8Array[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      if (i + 1 < prev.length) next.push(hashPairBytes(prev[i], prev[i + 1]));
      else next.push(prev[i]);
    }
    layers.push(next);
  }

  const root = bytesToHex32(layers[layers.length - 1][0]);
  let proofs: RewardsTree["proofs"] | null = null;

  return {
    root,
    leaves: leafNodes.length,
    get proofs() {
      if (proofs) return proofs;
      proofs = new Map();
      for (let leafIdx = 0; leafIdx < leafNodes.length; leafIdx++) {
        const proof: Hash32[] = [];
        let idx = leafIdx;
        for (let level = 0; level < layers.length - 1; level++) {
          const layer = layers[level];
          const pairIdx = idx ^ 1;
          if (pairIdx < layer.length) proof.push(bytesToHex32(layer[pairIdx]));
          idx >>= 1;
        }
        proofs.set(leafNodes[leafIdx].user, {
          entitlement: leafNodes[leafIdx].entitlement,
          proof,
        });
      }
      return proofs;
    },
  };
}

/** Recomputes root from leaf + proof (used internally and for sentinel verification in tests). */
export function recomputeRoot(user: Addr, entitlement: bigint, proof: readonly Hash32[]): Hash32 {
  let computed = hashLeafBytes(user, entitlement);
  for (const sib of proof) {
    computed = hashPairBytes(computed, hex32ToBytes(sib));
  }
  return bytesToHex32(computed);
}

/** Verifies a claimable proof matching `programs/hlo/src/merkle.rs::verify_proof` 1:1 (rejects SENTINEL). */
export function verifyProof(root: Hash32, user: Addr, entitlement: bigint, proof: readonly Hash32[]): boolean {
  if (proof.length > MAX_PROOF_DEPTH || user === SENTINEL) return false;
  try {
    return recomputeRoot(user, entitlement, proof) === root;
  } catch {
    return false;
  }
}
