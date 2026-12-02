import { isValidPubkey, type Addr } from "./address.js";

export interface FeeRow {
  minute: number;
  user: Addr; // canonical Solana base58 pubkey
  fee: bigint; // 1e-6 USDC, > 0
}

export const TABLE_HEADER = "minute,user,fee";
const ROW_RE = /^(0|[1-9]\d*),([1-9A-HJ-NP-Za-km-z]{32,44}),([1-9]\d*)$/;

const cmp = (a: FeeRow, b: FeeRow) => a.minute - b.minute || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0);

export function tableCsv(rows: readonly FeeRow[]): string {
  return [TABLE_HEADER, ...rows.map((r) => `${r.minute},${r.user},${r.fee}`)].join("\n");
}

export function parseTableCsv(text: string): FeeRow[] {
  const lines = text.split("\n");
  if (lines[0] !== TABLE_HEADER) throw new Error("bad table header");
  const rows: FeeRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const m = ROW_RE.exec(lines[i]);
    if (!m || !isValidPubkey(m[2])) throw new Error(`bad table line ${i + 1}`);
    const row: FeeRow = { minute: Number(m[1]), user: m[2] as Addr, fee: BigInt(m[3]) };
    if (rows.length > 0 && cmp(rows[rows.length - 1], row) >= 0) throw new Error(`table out of order at line ${i + 1}`);
    rows.push(row);
  }
  return rows;
}

/** Rows -> minute -> user -> summed fee (1e-6 USDC). */
export function feesByMinute(rows: readonly FeeRow[]): Map<number, Map<Addr, bigint>> {
  const out = new Map<number, Map<Addr, bigint>>();
  for (const r of rows) {
    let m = out.get(r.minute);
    if (!m) out.set(r.minute, (m = new Map()));
    m.set(r.user, (m.get(r.user) ?? 0n) + r.fee);
  }
  return out;
}
