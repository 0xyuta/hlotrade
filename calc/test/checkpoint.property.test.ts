import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyEpochCheckpoint,
  encodePubkey,
  HLO,
  MAX_SUPPLY,
  modelAEpochBounds,
  newEpochCalcState,
  POOL_RESERVE,
  splitClaim90_10,
  type Addr,
  type BetSettlementInput,
} from "../src/index.js";
import { epochSeedFor } from "./helpers/seeds.js";

const WALLETS: Addr[] = Array.from({ length: 8 }, (_, i) => {
  const b = new Uint8Array(32);
  b[0] = i + 1;
  b[31] = 0x77;
  return encodePubkey(b);
});

describe("Model A Smooth + Losers-Only property invariants", () => {
  it("preserves exact conservation, supply cap, net-deflationary bound, and winner/refund zero exclusion across random epochs", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            priceMicroUsdc: fc.bigInt({ min: 1_000n, max: 5_000_000n }),
            wantPop: fc.boolean(),
            bets: fc.array(
              fc.record({
                refunded: fc.boolean(),
                winningYes: fc.boolean(),
                fee: fc.bigInt({ min: 20_000n, max: 50_000_000n }),
                stakes: fc.array(
                  fc.record({
                    who: fc.integer({ min: 0, max: WALLETS.length - 1 }),
                    yes: fc.boolean(),
                    stake: fc.bigInt({ min: 1_000_000n, max: 20_000_000n }),
                  }),
                  { minLength: 2, maxLength: 6 },
                ),
              }),
              { minLength: 0, maxLength: 4 },
            ),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        (epochs) => {
          const state = newEpochCalcState({ epochLaunchTime: 1_700_000_000, epochSeconds: 300, odds: 60 });
          let nextBetId = 1n;
          const claimed = new Map<Addr, bigint>();
          let cumulativeRefined = 0n;
          let burned = 0n;

          for (let e = 0; e < epochs.length; e++) {
            const spec = epochs[e];
            const betInputs: BetSettlementInput[] = [];
            const winnersOnlyInThisEpoch = new Set<Addr>();
            const losersInThisEpoch = new Set<Addr>();

            for (const b of spec.bets) {
              // Deduplicate wallets within a single bet (matching programs/bets init PDA)
              const dedup = new Map<Addr, { side: "yes" | "no"; stake: bigint }>();
              for (const st of b.stakes) {
                const u = WALLETS[st.who];
                if (!dedup.has(u)) dedup.set(u, { side: st.yes ? "yes" : "no", stake: st.stake });
              }
              const positions = [...dedup.entries()].map(([user, p]) => ({ user, side: p.side, stake: p.stake }));
              const hasYes = positions.some((p) => p.side === "yes");
              const hasNo = positions.some((p) => p.side === "no");

              const betId = nextBetId++;
              if (b.refunded || !hasYes || !hasNo) {
                betInputs.push({
                  betId,
                  epoch: e,
                  outcome: "refunded",
                  feeCollected: b.fee,
                  positions,
                });
              } else {
                const winningSide = b.winningYes ? "yes" : "no";
                betInputs.push({
                  betId,
                  epoch: e,
                  outcome: "settled",
                  feeCollected: b.fee,
                  winningSide,
                  positions,
                });
                for (const p of positions) {
                  if (p.side === winningSide) winnersOnlyInThisEpoch.add(p.user);
                  else losersInThisEpoch.add(p.user);
                }
              }
            }

            const hasSettled = betInputs.some((b) => b.outcome === "settled");
            const prevEntitled = new Map(state.earned);
            const prevPoints = new Map(state.points);

            // Simulate occasional claim -> refining delta
            let refinedDelta = 0n;
            if (e > 0) {
              for (const [u, ent] of state.earned) {
                const cl = claimed.get(u) ?? 0n;
                if (ent > cl) {
                  const { refined } = splitClaim90_10(ent - cl);
                  claimed.set(u, ent);
                  refinedDelta += refined;
                  cumulativeRefined += refined;
                  break;
                }
              }
            }

            const res = applyEpochCheckpoint(state, {
              epoch: e,
              refSlot: BigInt(1000 + e * 50),
              bets: betInputs,
              epochPriceMicroUsdc: spec.priceMicroUsdc,
              seed: hasSettled ? epochSeedFor(e, 60, spec.wantPop, BigInt(1000 + e * 50)) : undefined,
              burned,
              refined: refinedDelta,
              claimed,
              minimum: { fromEpoch: 0, units: 0n },
            });

            // 1. Exact atomic-unit conservation
            expect(res.toLosers + res.toVault).toBe(res.emitted);
            expect(res.totalEntitled + res.vault + res.refiningCarry).toBe(state.emitted + cumulativeRefined);

            // 2. On-chain programs/hlo bound never exceeded
            expect(res.totalEntitled <= res.cumulativeEmissionCap + cumulativeRefined).toBe(true);
            expect(POOL_RESERVE + res.totalEntitled - cumulativeRefined <= MAX_SUPPLY + burned).toBe(true);

            // 3. Net-deflationary bound 0.55 * F < 0.81 * F on every active epoch
            if (res.epochFeesMicroUsdc > 0n) {
              const b = modelAEpochBounds(res.epochFeesMicroUsdc, spec.priceMicroUsdc);
              expect(b.mintBound * b.effectivePriceMicroUsdc * 100n <= 55n * res.epochFeesMicroUsdc * HLO).toBe(true);
              expect(b.mintBound * b.effectivePriceMicroUsdc * 100n < 81n * res.epochFeesMicroUsdc * HLO).toBe(true);
            } else {
              expect(res.emitted).toBe(0n);
              expect(res.pop).toBeNull();
            }

            // 4. Pure winners in this epoch (who were not losers in any bet) gained 0 mined HLO and 0 points
            if (!res.pop) {
              for (const u of winnersOnlyInThisEpoch) {
                if (!losersInThisEpoch.has(u)) {
                  expect(res.points.get(u) ?? 0n).toBe(prevPoints.get(u) ?? 0n);
                  const prevT = prevEntitled.get(u) ?? 0n;
                  const minedAfter = res.totals.get(u)?.mined ?? 0n;
                  // Total earned can only change via refining, never via mined HLO
                  if (refinedDelta === 0n && state.refiningCarry === 0n) {
                    expect(res.entitlements.get(u) ?? 0n).toBe(prevT);
                  }
                  if (prevT === 0n) expect(minedAfter).toBe(0n);
                }
              }
            }

            // 5. Per-user breakdown invariant: mined + fromVault + refined == earned
            for (const [u, t] of res.totals) {
              expect(t.mined + t.fromVault + t.refined).toBe(res.entitlements.get(u) ?? 0n);
            }
          }
        },
      ),
      { numRuns: 75 },
    );
  });
});
