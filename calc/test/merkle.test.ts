import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildTree,
  encodePubkey,
  hashLeafBytes,
  hashPairBytes,
  recomputeRoot,
  SENTINEL,
  verifyProof,
  type Addr,
} from "../src/index.js";

const VECTOR = new URL("../../programs/hlo/tests/fixtures/merkle-vector.json", import.meta.url);

function syntheticPubkey(seed: number): Addr {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = (seed * 31 + i * 7) & 0xff;
  return encodePubkey(b);
}

const ENTRIES: [Addr, bigint][] = [
  [syntheticPubkey(1), 1_000_000_000n], // 1 HLO
  [syntheticPubkey(2), 250_000_000n], // 0.25 HLO
  [syntheticPubkey(3), 1n], // 1 lamport-unit of HLO
  [syntheticPubkey(4), 4_999_000_000_000_000n], // near 5M cap
  [syntheticPubkey(5), 123_456_789n],
];

describe("Solana domain-separated SHA-256 Merkle tree", () => {
  const ignoredZero = syntheticPubkey(99);
  const tree = buildTree(new Map([...ENTRIES, [ignoredZero, 0n]]));

  it("contains every non-zero entry plus the sentinel", () => {
    expect(tree.leaves).toBe(ENTRIES.length + 1);
    expect(tree.proofs.get(SENTINEL)?.entitlement).toBe(0n);
    expect(tree.proofs.has(ignoredZero)).toBe(false);
  });

  it("every non-sentinel proof verifies; tampered values and sentinel are rejected", () => {
    for (const [u, e] of ENTRIES) {
      const p = tree.proofs.get(u)!;
      expect(verifyProof(tree.root, u, e, p.proof)).toBe(true);
      expect(verifyProof(tree.root, u, e + 1n, p.proof)).toBe(false);
      expect(verifyProof(tree.root, syntheticPubkey(42), e, p.proof)).toBe(false);
    }
    const sentinelProof = tree.proofs.get(SENTINEL)!;
    expect(recomputeRoot(SENTINEL, 0n, sentinelProof.proof)).toBe(tree.root);
    expect(verifyProof(tree.root, SENTINEL, 0n, sentinelProof.proof)).toBe(false);
  });

  it("domain-separates leaves (0x00) from internal nodes (0x01)", () => {
    const leaf = hashLeafBytes(ENTRIES[0][0], ENTRIES[0][1]);
    const pair = hashPairBytes(leaf, leaf);
    expect(Buffer.from(leaf).equals(Buffer.from(pair))).toBe(false);
    // Commutative sorted pair
    const leaf2 = hashLeafBytes(ENTRIES[1][0], ENTRIES[1][1]);
    expect(Buffer.from(hashPairBytes(leaf, leaf2)).equals(Buffer.from(hashPairBytes(leaf2, leaf)))).toBe(true);
  });

  it("an empty map still has a non-zero root (sentinel only)", () => {
    const t = buildTree(new Map());
    expect(t.leaves).toBe(1);
    expect(t.root).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("is independent of insertion order", () => {
    expect(buildTree(new Map([...ENTRIES].reverse())).root).toBe(buildTree(new Map(ENTRIES)).root);
  });

  it("matches the shared vector verified by programs/hlo Rust tests (UPDATE_VECTOR=1 rewrites it)", () => {
    const t = buildTree(new Map(ENTRIES));
    const vector = {
      root: t.root,
      leaves: [...ENTRIES, [SENTINEL, 0n] as [Addr, bigint]].map(([user, e]) => ({
        user,
        entitlement: e.toString(),
        proof: t.proofs.get(user)!.proof,
      })),
    };
    const text = JSON.stringify(vector, null, 2) + "\n";
    if (process.env.UPDATE_VECTOR === "1" || !existsSync(VECTOR)) {
      mkdirSync(new URL(".", VECTOR), { recursive: true });
      writeFileSync(VECTOR, text);
    }
    expect(readFileSync(VECTOR, "utf8")).toBe(text);
  });

  it("computes proofs lazily once and exposes no dump method", () => {
    const t = buildTree(new Map(ENTRIES));
    expect(t).not.toHaveProperty("dump");
    expect(t.proofs).toBe(t.proofs);
  });
});
