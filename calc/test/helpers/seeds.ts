import { bytesToHex32, popsAt, type EpochSeed, type Hash32 } from "../../src/index.js";

/** The first 32-byte hash 0x00..01, 0x00..02, ... for which `want` holds. */
export function hashWhere(want: (h: Hash32) => boolean): Hash32 {
  const buf = new Uint8Array(32);
  for (let i = 1; ; i++) {
    buf[28] = (i >>> 24) & 0xff;
    buf[29] = (i >>> 16) & 0xff;
    buf[30] = (i >>> 8) & 0xff;
    buf[31] = i & 0xff;
    const h = bytesToHex32(buf);
    if (want(h)) return h;
  }
}

/** Deterministic seed for a single epoch `epoch` that pops iff `wantPop` is true. */
export function epochSeedFor(
  epoch: number,
  odds: number,
  wantPop: boolean,
  slot: bigint = 1000n + BigInt(epoch),
): EpochSeed {
  if (odds === 1 && !wantPop) throw new Error(`with odds 1 every active epoch pops (epoch ${epoch})`);
  return {
    epoch,
    slot,
    hash: hashWhere((h) => popsAt(h, epoch, odds) === wantPop),
  };
}
