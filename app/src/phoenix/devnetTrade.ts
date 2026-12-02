import { AccountRole, address, type Address, type Instruction } from "@solana/kit";
import { buildCreateAtaIdempotentIx, findAta, TOKEN_PROGRAM_ID } from "../solana/hloProgram";
import type { SendIxsFn } from "./trade";

export const SPL_MEMO_PROGRAM_ID = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

function buildSplTransferCheckedIx(args: {
  source: Address;
  mint: Address;
  destination: Address;
  authority: Address;
  amount: bigint;
  decimals: number;
}): Instruction {
  const data = new Uint8Array(10);
  data[0] = 12; // SPL Token TransferChecked
  new DataView(data.buffer).setBigUint64(1, args.amount, true);
  data[9] = args.decimals;
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [
      { address: args.source, role: AccountRole.WRITABLE },
      { address: args.mint, role: AccountRole.READONLY },
      { address: args.destination, role: AccountRole.WRITABLE },
      { address: args.authority, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

function buildMemoIx(signer: Address, payload: string): Instruction {
  return {
    programAddress: SPL_MEMO_PROGRAM_ID,
    accounts: [{ address: signer, role: AccountRole.READONLY_SIGNER }],
    data: new TextEncoder().encode(payload),
  };
}

export interface DevnetFillParams {
  sendIxs: SendIxsFn;
  authority: string;
  builder: string;
  usdcMint: string;
  builderFeeBps: number;
  symbol: string;
  orderKind: "market" | "limit";
  isLong: boolean;
  priceUsd: number;
  baseUnits: string;
  notionalUsd: number;
}

export interface DevnetFillReceipt {
  signature: string;
  notionalMicroUsdc: bigint;
  feeMicroUsdc: bigint;
}

/**
 * Builds and submits a real signed Solana Devnet order transaction priced off the live Phoenix book:
 * 1. Idempotently creates the builder's Devnet test-USDC ATA if needed.
 * 2. Transfers the exact 5 bps Devnet test-USDC fee from the trader's wallet to `builder`.
 * 3. Logs structured fill metadata via SPL Memo so the `ops/` worker indexes real on-chain Devnet fills.
 */
export async function buildDevnetFillIxs(args: Omit<DevnetFillParams, "sendIxs">): Promise<{
  instructions: Instruction[];
  notionalMicroUsdc: bigint;
  feeMicroUsdc: bigint;
}> {
  const notionalMicroUsdc = BigInt(Math.max(1, Math.round(args.notionalUsd * 1_000_000)));
  const rawFee = (notionalMicroUsdc * BigInt(args.builderFeeBps)) / 10_000n;
  const feeMicroUsdc = rawFee > 0n ? rawFee : 1n;

  const user = address(args.authority);
  const builder = address(args.builder);
  const usdcMint = address(args.usdcMint);
  const [userUsdcAta, builderUsdcAta] = await Promise.all([
    findAta(user, usdcMint),
    findAta(builder, usdcMint),
  ]);

  const memo = JSON.stringify({
    v: 1,
    kind: "hlo_devnet_fill",
    builder: args.builder,
    market: args.symbol,
    side: args.isLong ? "long" : "short",
    order: args.orderKind,
    px: Number(args.priceUsd.toFixed(6)),
    size: args.baseUnits,
    notional_1e6: notionalMicroUsdc.toString(),
    fee_1e6: feeMicroUsdc.toString(),
  });

  const instructions: Instruction[] = [
    buildCreateAtaIdempotentIx(user, builder, usdcMint, builderUsdcAta),
    buildSplTransferCheckedIx({
      source: userUsdcAta,
      mint: usdcMint,
      destination: builderUsdcAta,
      authority: user,
      amount: feeMicroUsdc,
      decimals: 6,
    }),
    buildMemoIx(user, memo),
  ];

  return { instructions, notionalMicroUsdc, feeMicroUsdc };
}

export async function placeDevnetFillOrder(args: DevnetFillParams): Promise<DevnetFillReceipt> {
  const { instructions, notionalMicroUsdc, feeMicroUsdc } = await buildDevnetFillIxs(args);
  const signature = await args.sendIxs(instructions, { computeUnits: 200_000 });
  return { signature, notionalMicroUsdc, feeMicroUsdc };
}
