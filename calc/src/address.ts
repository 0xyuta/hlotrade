import { base58 } from "@scure/base";

/** Canonical base58-encoded 32-byte Solana public key. */
export type Addr = string;

/** Canonical lowercase 0x-prefixed 32-byte hex hash. */
export type Hash32 = `0x${string}`;

/** 32 zero bytes in base58 (`Pubkey::default()`). Sentinel leaf; can never claim. */
export const SENTINEL: Addr = "11111111111111111111111111111111";

const HEX32_RE = /^0x[0-9a-f]{64}$/;

export function decodePubkey(addr: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(addr);
  } catch {
    throw new Error(`invalid Solana address "${addr}"`);
  }
  if (bytes.length !== 32 || base58.encode(bytes) !== addr) {
    throw new Error(`non-canonical Solana address "${addr}"`);
  }
  return bytes;
}

export function encodePubkey(bytes: Uint8Array): Addr {
  if (bytes.length !== 32) throw new Error(`expected 32 bytes for Solana pubkey, got ${bytes.length}`);
  return base58.encode(bytes);
}

export function isValidPubkey(addr: string): boolean {
  if (!addr || addr.length < 32 || addr.length > 44) return false;
  try {
    const bytes = base58.decode(addr);
    return bytes.length === 32 && base58.encode(bytes) === addr;
  } catch {
    return false;
  }
}

export function bytesToHex32(bytes: Uint8Array): Hash32 {
  if (bytes.length !== 32) throw new Error(`expected 32 bytes, got ${bytes.length}`);
  let out = "0x";
  for (let i = 0; i < 32; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out as Hash32;
}

export function hex32ToBytes(hex: string): Uint8Array {
  if (!HEX32_RE.test(hex)) throw new Error(`bad 32-byte hex "${hex}"`);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

/** Converts a Solana base58 blockhash into canonical 32-byte 0x hex. */
export function blockhashToHex(blockhashBase58: string): Hash32 {
  return bytesToHex32(decodePubkey(blockhashBase58));
}
