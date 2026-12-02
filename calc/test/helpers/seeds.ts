import { bytesToHex32, popsAt, type Hash32, type Seed } from "../../src/index.js";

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

/** Seeds for minutes from..through: minute m pops iff `pop` includes it (with these odds). */
export function seedsFor(
  from: number,
  through: number,
  o: { odds: number; pop?: readonly number[]; block?: (m: number) => bigint },
): Seed[] {
  const out: Seed[] = [];
  for (let m = from; m <= through; m++) {
    const want = o.pop?.includes(m) ?? false;
    if (o.odds === 1 && !want) throw new Error(`with odds 1 every minute pops (minute ${m})`);
    out.push({
      minute: m,
      block: o.block?.(m) ?? 1000n + BigInt(m),
      hash: hashWhere((h) => popsAt(h, m, o.odds) === want),
    });
  }
  return out;
}
