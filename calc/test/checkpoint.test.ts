import { describe, expect, it } from "vitest";
import {
  applyCheckpoint,
  deserializeState,
  encodePubkey,
  HLO,
  MAX_SUPPLY,
  newCalcState,
  parseFeeUnits,
  POOL_RESERVE,
  popsAt,
  serializeState,
  splitBuyback90_10,
  splitClaim90_10,
  type Addr,
  type CalcState,
  type CheckpointInput,
  type FeeRow,
} from "../src/index.js";
import { hashWhere, seedsFor } from "./helpers/seeds.js";

const A = encodePubkey(new Uint8Array(32).fill(1)) as Addr;
const B = encodePubkey(new Uint8Array(32).fill(2)) as Addr;
const C = encodePubkey(new Uint8Array(32).fill(3)) as Addr;
const E = HLO / 10n; // 0.1 HLO (1e8 atomic units)
const ODDS = 60;
const NO_MINIMUM = { fromMinute: 0, units: 0n };
const row = (minute: number, user: Addr, fee: bigint): FeeRow => ({ minute, user, fee });

const input = (
  s: CalcState,
  o: Partial<CheckpointInput> & { throughMinute: number; pop?: number[] },
): CheckpointInput => {
  const { pop, ...rest } = o;
  return {
    refBlock: 10n,
    rows: [],
    burned: 0n,
    refined: 0n,
    claimed: new Map(),
    minimum: NO_MINIMUM,
    quietFrom: 0,
    seeds: seedsFor(s.nextMinute, o.throughMinute, { odds: s.odds, pop }),
    ...rest,
  };
};

describe("Solana units & fee parsing", () => {
  it("uses 9-decimal HLO fitting in u64 and 1e-6 USDC fees", () => {
    expect(HLO).toBe(1_000_000_000n);
    expect(MAX_SUPPLY).toBe(5_000_000_000_000_000n);
    expect(MAX_SUPPLY < (1n << 64n)).toBe(true);
    expect(parseFeeUnits("0.005969")).toBe(5_969n);
    expect(parseFeeUnits("12.5")).toBe(12_500_000n);
  });
});

describe("activity-gated minutes, rolling vault pops & refining", () => {
  it("empty minutes mine 0 trader HLO and add only 0.1 HLO to the vault", () => {
    const s = newCalcState(0, ODDS);
    const r = applyCheckpoint(s, input(s, { throughMinute: 3, quietFrom: 0 }));
    expect(r.emitted).toBe(4n * E);
    expect(r.toVault).toBe(4n * E);
    expect(r.vault).toBe(4n * E);
    expect(r.totalEntitled).toBe(0n);
  });

  it("minute with traders distributes 1 HLO proportionally + 0.1 HLO to vault", () => {
    const s = newCalcState(0, ODDS);
    const r = applyCheckpoint(s, input(s, { throughMinute: 2, rows: [row(0, A, 100n), row(1, A, 100n), row(1, B, 300n)] }));
    expect(r.entitlements.get(A)).toBe((125n * E) / 10n);
    expect(r.entitlements.get(B)).toBe((75n * E) / 10n);
    expect(r.vault).toBe(3n * E);
    expect(r.points).toEqual(new Map([[A, 200n], [B, 300n]]));
  });

  it("vault pop pays 90% to wallets meeting minimum, keeps 10% + dust, resets all points", () => {
    const ONE = 100_000n;
    const s = newCalcState(0, ODDS);
    const r = applyCheckpoint(
      s,
      input(s, {
        throughMinute: 0,
        minimum: { fromMinute: 0, units: ONE },
        pop: [0],
        rows: [row(0, A, ONE), row(0, B, 3n * ONE), row(0, C, ONE - 1n)],
      }),
    );
    expect(r.pops).toHaveLength(1);
    expect(r.pops[0].recipients).toBe(2);
    expect(r.pops[0].pointsTotal).toBe(4n * ONE);
    expect(r.totals.get(C)!.fromVault).toBe(0n);
    expect(r.points.size).toBe(0);
    expect(r.pointsTotal).toBe(0n);
  });

  it("same blockhash draws separately across minutes", () => {
    const h = hashWhere((x) => popsAt(x, 0, ODDS) && !popsAt(x, 1, ODDS));
    const s = newCalcState(0, ODDS);
    const r = applyCheckpoint(s, {
      ...input(s, { throughMinute: 1, rows: [row(0, A, 100n)] }),
      seeds: [
        { minute: 0, block: 7n, hash: h },
        { minute: 1, block: 7n, hash: h },
      ],
    });
    expect(r.pops.map((p) => p.minute)).toEqual([0]);
  });

  it("state v3 round-trips cleanly", () => {
    const s = newCalcState(1_700_000_000, ODDS);
    applyCheckpoint(s, input(s, { throughMinute: 2, rows: [row(0, A, 500n), row(2, B, 200n)], pop: [1] }));
    const restored = deserializeState(serializeState(s));
    expect(serializeState(restored)).toBe(serializeState(s));
    expect(JSON.parse(serializeState(s)).v).toBe(3);
  });
});

describe("5M SPL supply cap + 10% refining + 90% buyback burn cross-invariant", () => {
  it("simulated SPL mint.supply never drifts from calc room or exceeds 5,000,000 HLO", () => {
    const s = newCalcState(0, ODDS);
    // Start 2.5 HLO below the 5M cap
    const initialRoom = MAX_SUPPLY - POOL_RESERVE;
    s.emitted = initialRoom - 25n * E;

    let mintSupply = POOL_RESERVE + s.emitted; // assume all prior emissions were already minted
    let totalBurned = 0n;
    const claimed = new Map<Addr, bigint>();

    // Minute 0 & 1: 2.2 HLO emitted (1.0 trader + 0.1 vault each) -> 0.3 HLO left
    const r1 = applyCheckpoint(
      s,
      input(s, {
        throughMinute: 1,
        refBlock: 100n,
        rows: [row(0, A, 500n), row(1, B, 500n)],
        burned: totalBurned,
        refined: 0n,
        claimed,
      }),
    );
    expect(r1.emitted).toBe(22n * E);

    // User A claims -> 90% minted, 10% refined (matches programs/hlo/src/math.rs)
    const entA = r1.entitlements.get(A)!;
    const claimA = splitClaim90_10(entA);
    claimed.set(A, entA);
    mintSupply += claimA.paid;
    expect(mintSupply <= MAX_SUPPLY).toBe(true);

    // Minute 2: remaining 0.3 HLO room exhausted + A's 10% refining redistributed to unclaimed B
    const r2 = applyCheckpoint(
      s,
      input(s, {
        throughMinute: 2,
        refBlock: 200n,
        rows: [row(2, C, 500n)],
        burned: totalBurned,
        refined: claimA.refined,
        claimed,
      }),
    );
    expect(r2.emitted).toBe(3n * E); // capped at exact remaining room!
    expect(r2.refiningShared + r2.refiningCarry).toBe(claimA.refined);
    // Both B (1.0 HLO unclaimed) and C (0.3 HLO newly mined in m2) share A's refining proportionally
    expect(r2.entitlements.get(B)).toBe(10n * E + (claimA.refined * 10n) / 13n);
    expect(r2.entitlements.get(C)).toBe(3n * E + (claimA.refined * 3n) / 13n);

    // Minute 3: 0 room left -> 0 emitted
    const r3 = applyCheckpoint(
      s,
      input(s, {
        throughMinute: 3,
        refBlock: 300n,
        rows: [row(3, A, 500n)],
        burned: totalBurned,
        refined: 0n,
        claimed,
      }),
    );
    expect(r3.emitted).toBe(0n);

    // Buyback of 100 HLO -> 90 HLO burned, 10 HLO to stakers
    const buyback = splitBuyback90_10(100n * HLO);
    expect(buyback.burned).toBe(90n * HLO);
    expect(buyback.toStakers).toBe(10n * HLO);
    mintSupply -= buyback.burned;
    totalBurned += buyback.burned;

    // Minute 4: burn freed 90 HLO of room -> full 1.1 HLO emits again!
    const r4 = applyCheckpoint(
      s,
      input(s, {
        throughMinute: 4,
        refBlock: 400n,
        rows: [row(4, A, 500n)],
        burned: totalBurned,
        refined: 0n,
        claimed,
      }),
    );
    expect(r4.emitted).toBe(11n * E);

    // All remaining users claim everything; SPL supply must remain strictly <= MAX_SUPPLY
    for (const [u, ent] of r4.entitlements) {
      const prev = claimed.get(u) ?? 0n;
      if (ent > prev) {
        const { paid } = splitClaim90_10(ent - prev);
        mintSupply += paid;
        claimed.set(u, ent);
      }
    }
    expect(mintSupply <= MAX_SUPPLY).toBe(true);
  });
});
