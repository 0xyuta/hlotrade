import { describe, expect, it } from "vitest";
import { encodePubkey, parseTableCsv, tableCsv, type Addr, type FeeRow } from "../src/index.js";

const A = encodePubkey(new Uint8Array(32).fill(1)) as Addr;
const B = encodePubkey(new Uint8Array(32).fill(2)) as Addr;
const [first, second] = A < B ? [A, B] : [B, A];

const rows: FeeRow[] = [
  { minute: 0, user: first, fee: 1n },
  { minute: 1, user: second, fee: 5n },
];

describe("Solana fee table csv", () => {
  it("csv is canonical", () => {
    expect(tableCsv(rows)).toBe(`minute,user,fee\n0,${first},1\n1,${second},5`);
    expect(tableCsv([])).toBe("minute,user,fee");
  });

  it("parseTableCsv round-trips and rejects unsorted, duplicate, or invalid pubkeys", () => {
    expect(parseTableCsv(tableCsv(rows))).toEqual(rows);
    expect(parseTableCsv("minute,user,fee")).toEqual([]);
    expect(() => parseTableCsv(`minute,user,fee\n1,${second},5\n0,${first},1`)).toThrow(/order/);
    expect(() => parseTableCsv(`minute,user,fee\n0,${first},1\n0,${first},2`)).toThrow(/order/);
    expect(() => parseTableCsv(`minute,user,fee\n0,${first},0`)).toThrow(/bad table line/);
    expect(() => parseTableCsv(`minute,user,fee\n0,0x00000000000000000000000000000000000000aa,1`)).toThrow(/bad table line/);
    expect(() => parseTableCsv(`wrong\n`)).toThrow(/header/);
  });
});
