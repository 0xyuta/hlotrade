import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodePubkey, type Addr } from "@hlo/calc";
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { parseFlightFillsFromTx, type RawFlightTx } from "../src/flight-parser.js";
import { FlightIndexer, type IndexerRpc } from "../src/indexer.js";
import { Store } from "../src/store.js";

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/flight-mainnet-txs.json", import.meta.url), "utf8"),
) as { batched: RawFlightTx; singleFill: RawFlightTx };

const OWNER_ALICE = encodePubkey(new Uint8Array(32).fill(11)) as Addr;

describe("FlightIndexer persistence, dedupe, and immutability", () => {
  it("dedupes (signature, ixIndex) across WS + poller overlap and restarts, resolves owner, and protects sealed minutes", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "hlo-idx-test-"));
    try {
      const baseFill = parseFlightFillsFromTx(fixtures.batched)[0];
      const launchTime = fixtures.batched.blockTime! - 75; // places fill in minute 1
      let resolveCalls = 0;

      const rpc: IndexerRpc = {
        async getSignaturesForAddress() {
          return [{ signature: fixtures.batched.signature, err: null }];
        },
        async getTransaction(sig) {
          return sig === fixtures.batched.signature ? fixtures.batched : null;
        },
        async resolveTraderOwner() {
          resolveCalls++;
          return OWNER_ALICE;
        },
      };

      const store = new Store(tmp);
      const opts = {
        launchTime,
        builderAuthority: baseFill.builderAuthority,
        builderTraderAccount: address(baseFill.builderTraderAccount),
      };

      // 1. Live WS delivers tx first
      const idx1 = new FlightIndexer(store, rpc, opts);
      expect(await idx1.ingestSignature(fixtures.batched.signature, 0)).toBe(1);
      expect(resolveCalls).toBe(1);

      // 2. 15s fallback poller returns the EXACT same tx -> 0 new fills added (no double count!)
      expect(await idx1.pollNewFills(0)).toBe(0);
      expect(idx1.rowsForRange(0, 5)).toEqual([
        { minute: 1, user: OWNER_ALICE, fee: baseFill.collectedFeeMicroUsdc },
      ]);

      // 3. Process restarts from persisted state -> still deduped & owner cached
      const idx2 = new FlightIndexer(new Store(tmp), rpc, opts);
      expect(await idx2.ingestSignature(fixtures.batched.signature, 0)).toBe(0);
      expect(idx2.rowsForRange(0, 5)).toEqual([
        { minute: 1, user: OWNER_ALICE, fee: baseFill.collectedFeeMicroUsdc },
      ]);

      // 4. Late fill arriving for an already-sealed minute (sealedNextMinute = 2) is NEVER added to minute 1
      const lateTx: RawFlightTx = {
        ...fixtures.batched,
        signature: "LateSig1111111111111111111111111111111111111111111111111111111111",
      };
      expect(await idx2.ingestTransaction(lateTx, 2)).toBe(0);
      expect(idx2.rowsForRange(0, 5)).toEqual([
        { minute: 1, user: OWNER_ALICE, fee: baseFill.collectedFeeMicroUsdc },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
