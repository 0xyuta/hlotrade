import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyCheckpoint,
  encodePubkey,
  HLO,
  MAX_SUPPLY,
  newCalcState,
  POOL_RESERVE,
  splitBuyback90_10,
  splitClaim90_10,
  type Addr,
  type FeeRow,
} from "../src/index.js";
import { seedsFor } from "./helpers/seeds.js";

const USERS: readonly Addr[] = [1, 2, 3].map((n) => encodePubkey(new Uint8Array(32).fill(n)));
const ODDS = 3;
const MINIMUM = { fromMinute: 5, units: 50n };
const popBits = fc.array(fc.boolean(), { minLength: 30, maxLength: 30 });
const popList = (bits: readonly boolean[]) => bits.flatMap((b, m) => (b ? [m] : []));

describe("Solana emission & supply-cap property invariants", () => {
  it("quiet minutes + rolling pops conserve emitted HLO identically across arbitrary checkpoint splits", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 29 }), fc.integer({ min: 0, max: 2 }), fc.bigInt({ min: 1n, max: 10n ** 7n })), { maxLength: 20 }),
        fc.array(fc.integer({ min: 0, max: 29 }), { maxLength: 6 }),
        popBits,
        fc.integer({ min: 0, max: 31 }),
        (raw, cuts, bits, quietFrom) => {
          const rows: FeeRow[] = raw.map(([minute, u, fee]) => ({ minute, user: USERS[u], fee }));
          const pop = popList(bits);
          const ends = [...new Set([...cuts, 29])].sort((a, b) => a - b);
          const s = newCalcState(0, ODDS);
          let from = 0;
          let toTraders = 0n;
          let popped = 0n;
          let emitted = 0n;
          let last;
          for (const end of ends) {
            last = applyCheckpoint(s, {
              minimum: MINIMUM,
              quietFrom,
              throughMinute: end,
              refBlock: 1n,
              rows: rows.filter((r) => r.minute >= from && r.minute <= end),
              seeds: seedsFor(from, end, { odds: ODDS, pop }),
              burned: 0n,
              refined: 0n,
              claimed: new Map(),
            });
            toTraders += last.toTraders;
            emitted += last.emitted;
            popped += last.pops.reduce((a, p) => a + p.amount, 0n);
            from = end + 1;
          }
          const traded = new Set(rows.map((r) => r.minute));
          let want = 0n;
          for (let m = 0; m < 30; m++) want += m >= quietFrom && !traded.has(m) ? HLO / 10n : (HLO * 11n) / 10n;
          expect(emitted).toBe(want);
          expect(toTraders + popped + last!.vault).toBe(want);
          expect(last!.totalEntitled).toBe(toTraders + popped);
        },
      ),
    );
  });

  it("5M SPL cap + 10% refining + 90% buyback burns never allow mint.supply > MAX_SUPPLY", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 20n * HLO }), // headroom below cap
        fc.bigInt({ min: 0n, max: 100n * HLO }), // buyback total
        fc.array(fc.tuple(fc.integer({ min: 0, max: 14 }), fc.integer({ min: 0, max: 2 }), fc.bigInt({ min: 1n, max: 10n ** 6n })), { maxLength: 25 }),
        (headroom, buybackAmt, raw) => {
          const rows: FeeRow[] = raw.map(([minute, u, fee]) => ({ minute, user: USERS[u], fee }));
          const s = newCalcState(0, ODDS);
          const preEmitted = MAX_SUPPLY - POOL_RESERVE - headroom;
          s.emitted = preEmitted;
          let mintSupply = POOL_RESERVE + preEmitted;
          let totalBurned = 0n;
          const claimed = new Map<Addr, bigint>();

          const r1 = applyCheckpoint(s, {
            minimum: MINIMUM,
            quietFrom: 0,
            throughMinute: 7,
            refBlock: 10n,
            rows: rows.filter((r) => r.minute <= 7),
            seeds: seedsFor(0, 7, { odds: ODDS, pop: [3] }),
            burned: 0n,
            refined: 0n,
            claimed,
          });

          let refinedDelta = 0n;
          const ent0 = r1.entitlements.get(USERS[0]) ?? 0n;
          if (ent0 > 0n) {
            const { paid, refined } = splitClaim90_10(ent0);
            mintSupply += paid;
            refinedDelta += refined;
            claimed.set(USERS[0], ent0);
          }

          const { burned } = splitBuyback90_10(buybackAmt);
          const actualBurn = burned < mintSupply ? burned : 0n;
          mintSupply -= actualBurn;
          totalBurned += actualBurn;

          const r2 = applyCheckpoint(s, {
            minimum: MINIMUM,
            quietFrom: 0,
            throughMinute: 14,
            refBlock: 20n,
            rows: rows.filter((r) => r.minute > 7),
            seeds: seedsFor(8, 14, { odds: ODDS, pop: [12] }),
            burned: totalBurned,
            refined: refinedDelta,
            claimed,
          });

          for (const [u, ent] of r2.entitlements) {
            const prev = claimed.get(u) ?? 0n;
            if (ent > prev) {
              const { paid } = splitClaim90_10(ent - prev);
              mintSupply += paid;
              claimed.set(u, ent);
            }
          }
          expect(mintSupply <= MAX_SUPPLY).toBe(true);
        },
      ),
    );
  });
});
