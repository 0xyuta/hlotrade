import { describe, expect, it } from "vitest";
import {
  applyEpochCheckpoint,
  buildTree,
  computeEpochLoserWeights,
  DEFAULT_P_MIN_MICRO_USDC,
  deserializeEpochState,
  encodePubkey,
  epochTableCsv,
  HLO,
  MAX_EPOCH_EMISSION,
  MAX_SUPPLY,
  modelAEpochBounds,
  newEpochCalcState,
  parseEpochTableCsv,
  POOL_RESERVE,
  serializeEpochState,
  splitClaim90_10,
  verifyProof,
  WEIGHT_SCALE,
  type Addr,
  type BetSettlementInput,
} from "../src/index.js";
import { epochSeedFor } from "./helpers/seeds.js";

function wallet(n: number): Addr {
  const b = new Uint8Array(32);
  b[0] = (n >>> 8) & 0xff;
  b[1] = n & 0xff;
  b[31] = 0x42;
  return encodePubkey(b);
}

const ALICE = wallet(1);
const BOB = wallet(2);
const CAROL = wallet(3);
const DAVE = wallet(4);
const EVE = wallet(5);
const ZERO_MIN = { fromEpoch: 0, units: 0n };

describe("Model A Smooth bounds & net-deflationary guarantees", () => {
  it("matches programs/hlo::model_a_epoch_bounds 1:1 on 0-fee, P_min clamp, and E_max ceiling", () => {
    expect(modelAEpochBounds(0n, 50_000n)).toEqual({
      effectivePriceMicroUsdc: 50_000n,
      eBound: 0n,
      vaultBound: 0n,
      mintBound: 0n,
    });

    // $1.00 fees at $0.05 -> 0.50 * 1.00 / 0.05 = 10 HLO losers + 1 HLO vault = 11 HLO
    const r1 = modelAEpochBounds(1_000_000n, 50_000n);
    expect(r1.eBound).toBe(10n * HLO);
    expect(r1.vaultBound).toBe(1n * HLO);
    expect(r1.mintBound).toBe(11n * HLO);

    // Flash-dump price $0.001 is clamped strictly to P_min ($0.05)
    expect(modelAEpochBounds(1_000_000n, 1_000n)).toEqual(r1);

    // Viral epoch ($100 fees at $0.05 -> unclamped 1,000 HLO) caps at 62.5 HLO + 6.25 HLO vault
    const rCap = modelAEpochBounds(100_000_000n, 50_000n);
    expect(rCap.eBound).toBe(MAX_EPOCH_EMISSION);
    expect(rCap.vaultBound).toBe(6_250_000_000n);
    expect(rCap.mintBound).toBe(68_750_000_000n);

    // Higher price $1.00 with $10 fees -> 0.50 * 10 / 1.00 = 5 HLO + 0.5 HLO vault = 5.5 HLO
    const rHigh = modelAEpochBounds(10_000_000n, 1_000_000n);
    expect(rHigh.eBound).toBe(5n * HLO);
    expect(rHigh.vaultBound).toBe(500_000_000n);
    expect(rHigh.mintBound).toBe(5_500_000_000n);
  });

  it("enforces 0.55 * F < 0.81 * F net-deflationary bound across prices $0.05-$5.00 and volumes", () => {
    const prices = [50_000n, 100_000n, 250_000n, 1_000_000n, 5_000_000n];
    const fees = [20_000n, 200_000n, 1_000_000n, 10_000_000n, 500_000_000n];
    for (const p of prices) {
      for (const f of fees) {
        const b = modelAEpochBounds(f, p);
        // Value of minted HLO in micro-USDC = (mintBound * eff_p) / 10^9
        // Must stay <= 0.55 * F (which is strictly below 0.81 * F permanent SPL buyback burn)
        expect(b.mintBound * b.effectivePriceMicroUsdc * 100n <= 55n * f * HLO).toBe(true);
        expect(b.mintBound * b.effectivePriceMicroUsdc * 100n < 81n * f * HLO).toBe(true);
      }
    }
  });
});

describe("Losers-only per-bet weighting & zero-dust accounting", () => {
  it("gives winners strictly 0 and refunded bets (1% fee) strictly 0 weight, HLO, and vault points", () => {
    const bets: BetSettlementInput[] = [
      {
        betId: 1n,
        epoch: 0,
        outcome: "settled",
        feeCollected: 400_000n, // 2% of $20 duel
        winningSide: "yes",
        positions: [
          { user: ALICE, side: "yes", stake: 10_000_000n }, // WINNER -> 0
          { user: BOB, side: "no", stake: 10_000_000n }, // LOSER -> 100% of weight
        ],
      },
      {
        betId: 2n,
        epoch: 0,
        outcome: "refunded",
        feeCollected: 100_000n, // 1% refund fee -> MUST BE IGNORED
        positions: [
          { user: CAROL, side: "yes", stake: 5_000_000n },
          { user: DAVE, side: "yes", stake: 5_000_000n },
        ],
      },
    ];

    const w = computeEpochLoserWeights(bets, 0);
    expect(w.totalFeesMicroUsdc).toBe(400_000n);
    expect(w.settledBetCount).toBe(1);
    expect(w.refundedBetCount).toBe(1);
    expect(w.byUser.has(ALICE)).toBe(false);
    expect(w.byUser.has(CAROL)).toBe(false);
    expect(w.byUser.has(DAVE)).toBe(false);
    expect(w.byUser.get(BOB)).toBe(400_000n * WEIGHT_SCALE);
    expect(parseEpochTableCsv(epochTableCsv(w.rows))).toEqual(w.rows);
  });

  it("rolls sub-lamport rounding dust into the vault on odd 3-way group splits so sum(paid)+toVault === E+Vault_Add", () => {
    const s = newEpochCalcState({ epochLaunchTime: 1_700_000_000, epochSeconds: 300, odds: 60 });
    // $10 pot -> 2% fee = 200_000 micro-USDC at $0.05 -> E = 2.0 HLO, Vault_Add = 0.2 HLO
    // 3 equal losers on NO ($1, $1, $1): 2_000_000_000 / 3 = 666_666_666 each -> 2 atomic units dust -> vault!
    const bet: BetSettlementInput = {
      betId: 10n,
      epoch: 0,
      outcome: "settled",
      feeCollected: 200_000n,
      winningSide: "yes",
      positions: [
        { user: DAVE, side: "yes", stake: 7_000_000n }, // winner -> 0
        { user: ALICE, side: "no", stake: 1_000_000n },
        { user: BOB, side: "no", stake: 1_000_000n },
        { user: CAROL, side: "no", stake: 1_000_000n },
      ],
    };

    const r0 = applyEpochCheckpoint(s, {
      epoch: 0,
      refSlot: 100n,
      bets: [bet],
      epochPriceMicroUsdc: 50_000n,
      seed: epochSeedFor(0, 60, false, 100n),
      burned: 0n,
      refined: 0n,
      claimed: new Map(),
      minimum: ZERO_MIN,
    });

    expect(r0.eBound).toBe(2n * HLO);
    expect(r0.vaultBound).toBe(200_000_000n);
    expect(r0.entitlements.has(DAVE)).toBe(false);
    expect(r0.entitlements.get(ALICE)).toBe(666_666_666n);
    expect(r0.entitlements.get(BOB)).toBe(666_666_666n);
    expect(r0.entitlements.get(CAROL)).toBe(666_666_666n);
    expect(r0.roundingDustToVault).toBe(2n);
    expect(r0.toLosers).toBe(1_999_999_998n);
    expect(r0.toVault).toBe(200_000_002n);
    expect(r0.toLosers + r0.toVault).toBe(r0.eBound + r0.vaultBound);
    expect(r0.totalEntitled + r0.vault).toBe(r0.cumulativeEmissionCap);
  });
});

describe("Strict 1-epoch lifecycle, quiet epochs, vault pops, refining, and serialization", () => {
  it("skips seed & never pops on 0-fee epochs, pops on active epochs, redistributes 10% refining, and verifies Merkle proofs", () => {
    const s = newEpochCalcState({ epochLaunchTime: 1_700_000_000, epochSeconds: 300, odds: 60 });

    // Epoch 0: quiet (0 fees, refunded bet only) -> NO seed required, 0 emitted, no pop!
    const r0 = applyEpochCheckpoint(s, {
      epoch: 0,
      refSlot: 50n,
      bets: [
        {
          betId: 1n,
          epoch: 0,
          outcome: "refunded",
          feeCollected: 50_000n,
          positions: [{ user: EVE, side: "yes", stake: 5_000_000n }],
        },
      ],
      epochPriceMicroUsdc: DEFAULT_P_MIN_MICRO_USDC,
      burned: 0n,
      refined: 0n,
      claimed: new Map(),
      minimum: ZERO_MIN,
    });
    expect(r0.epochFeesMicroUsdc).toBe(0n);
    expect(r0.emitted).toBe(0n);
    expect(r0.vault).toBe(0n);
    expect(r0.pop).toBeNull();
    expect(r0.totalEntitled).toBe(0n);
    expect(buildTree(r0.entitlements).root).toMatch(/^0x[0-9a-f]{64}$/);

    // Cannot skip epoch 1 to epoch 2
    expect(() =>
      applyEpochCheckpoint(s, {
        epoch: 2,
        refSlot: 60n,
        bets: [],
        epochPriceMicroUsdc: 50_000n,
        burned: 0n,
        refined: 0n,
        claimed: new Map(),
        minimum: ZERO_MIN,
      }),
    ).toThrow(/strict 1-epoch/);

    // Active Epoch 1 without seed must fail
    const activeBet1: BetSettlementInput = {
      betId: 2n,
      epoch: 1,
      outcome: "settled",
      feeCollected: 1_000_000n, // $1 fee at $0.05 -> 10 HLO losers + 1 HLO vault
      winningSide: "no",
      positions: [
        { user: ALICE, side: "yes", stake: 30_000_000n }, // 75% loser -> 7.5 HLO
        { user: BOB, side: "yes", stake: 10_000_000n }, // 25% loser -> 2.5 HLO
        { user: CAROL, side: "no", stake: 40_000_000n }, // winner -> 0
      ],
    };
    expect(() =>
      applyEpochCheckpoint(s, {
        epoch: 1,
        refSlot: 100n,
        bets: [activeBet1],
        epochPriceMicroUsdc: 50_000n,
        burned: 0n,
        refined: 0n,
        claimed: new Map(),
        minimum: ZERO_MIN,
      }),
    ).toThrow(/requires a Solana blockhash seed/);

    // Epoch 1 settles with a VAULT POP!
    const r1 = applyEpochCheckpoint(s, {
      epoch: 1,
      refSlot: 100n,
      bets: [activeBet1],
      epochPriceMicroUsdc: 50_000n,
      seed: epochSeedFor(1, 60, true, 100n),
      burned: 0n,
      refined: 0n,
      claimed: new Map(),
      minimum: ZERO_MIN,
    });
    expect(r1.pop).not.toBeNull();
    expect(r1.pop!.amount).toBe(900_000_000n); // 90% of 1 HLO vault
    expect(r1.pop!.kept).toBe(100_000_000n); // 10% stays in vault
    expect(r1.pointsTotal).toBe(0n); // points reset on pop
    expect(r1.entitlements.get(ALICE)).toBe(7_500_000_000n + 675_000_000n); // 8.175 HLO
    expect(r1.entitlements.get(BOB)).toBe(2_500_000_000n + 225_000_000n); // 2.725 HLO
    expect(r1.totalEntitled + r1.vault).toBe(11n * HLO);

    // Merkle tree proofs verify 1:1
    const tree1 = buildTree(r1.entitlements);
    const aliceProof = tree1.proofs.get(ALICE)!;
    expect(verifyProof(tree1.root, ALICE, aliceProof.entitlement, aliceProof.proof)).toBe(true);
    expect(verifyProof(tree1.root, CAROL, 1n, [])).toBe(false);

    // Round-trip serialization preserves exact state
    const restored = deserializeEpochState(serializeEpochState(s));
    expect(serializeEpochState(restored)).toBe(serializeEpochState(s));

    // Alice claims -> 10% refined goes to unclaimed Bob on Epoch 2 (quiet epoch!)
    const aliceEnt = r1.entitlements.get(ALICE)!;
    const { refined } = splitClaim90_10(aliceEnt);
    const r2 = applyEpochCheckpoint(restored, {
      epoch: 2,
      refSlot: 150n,
      bets: [],
      epochPriceMicroUsdc: 50_000n,
      burned: 0n,
      refined,
      claimed: new Map([[ALICE, aliceEnt]]),
      minimum: ZERO_MIN,
    });
    expect(r2.emitted).toBe(0n);
    expect(r2.refiningShared).toBe(refined);
    expect(r2.entitlements.get(BOB)).toBe(r1.entitlements.get(BOB)! + refined);
    expect(r2.totalEntitled <= r2.cumulativeEmissionCap + refined).toBe(true);
    expect(r2.totalEntitled + r2.vault + r2.refiningCarry).toBe(11n * HLO + refined);
    expect(POOL_RESERVE + r2.totalEntitled <= MAX_SUPPLY).toBe(true);
  });
});
