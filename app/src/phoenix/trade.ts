import { Side, type PhoenixClient } from "@ellipsis-labs/rise";
import type { Instruction } from "@solana/kit";
import { FLIGHT_ORDER_CU } from "../wallet/tx";

export type SendIxsFn = (
  instructions: readonly Instruction[],
  opts?: { computeUnits?: number; priorityMicroLamports?: bigint },
) => Promise<string>;

/** Places a Flight-routed market order (IOC) signed directly by the user's Solana wallet. */
export async function placeFlightMarketOrder(args: {
  client: PhoenixClient;
  sendIxs: SendIxsFn;
  authority: string;
  symbol: string;
  isLong: boolean;
  baseUnits: string;
  slippagePct: number;
  refPrice: number;
}): Promise<string> {
  const side = args.isLong ? Side.Bid : Side.Ask;
  const slip = Math.max(0.001, Math.min(0.25, args.slippagePct / 100));
  const limitUsd = args.refPrice > 0 ? (args.isLong ? args.refPrice * (1 + slip) : args.refPrice * (1 - slip)) : undefined;

  const orderPacket = await args.client.orderPackets.buildMarketOrderPacket({
    symbol: args.symbol,
    side,
    baseUnits: args.baseUnits,
    ...(limitUsd && limitUsd > 0 ? { priceUsd: limitUsd.toFixed(6) } : {}),
  } as never);

  const ix = await args.client.ixs.buildPlaceMarketOrder({
    authority: args.authority as never,
    symbol: args.symbol as never,
    orderPacket,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  });

  return args.sendIxs([ix], { computeUnits: FLIGHT_ORDER_CU });
}

/**
 * Places a Flight-routed limit order (standard GTC — Post-Only intentionally omitted in v1
 * so every limit/market order routes cleanly through Flight).
 */
export async function placeFlightLimitOrder(args: {
  client: PhoenixClient;
  sendIxs: SendIxsFn;
  authority: string;
  symbol: string;
  isLong: boolean;
  priceUsd: string;
  baseUnits: string;
}): Promise<string> {
  const side = args.isLong ? Side.Bid : Side.Ask;
  const orderPacket = await args.client.orderPackets.buildLimitOrderPacket({
    symbol: args.symbol,
    side,
    priceUsd: args.priceUsd,
    baseUnits: args.baseUnits,
  });

  const ix = await args.client.ixs.buildPlaceLimitOrder({
    authority: args.authority as never,
    symbol: args.symbol as never,
    orderPacket,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  });

  return args.sendIxs([ix], { computeUnits: FLIGHT_ORDER_CU });
}

/** Cancels a resting limit order on Phoenix. */
export async function cancelPhoenixOrder(args: {
  client: PhoenixClient;
  sendIxs: SendIxsFn;
  authority: string;
  symbol: string;
  priceTicks: bigint;
  orderSequenceNumber: string;
}): Promise<string> {
  const ix = await args.client.ixs.buildCancelOrdersById({
    authority: args.authority as never,
    symbol: args.symbol as never,
    orders: [{ price: args.priceTicks, orderSequenceNumber: args.orderSequenceNumber }],
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  });
  return args.sendIxs([ix], { computeUnits: 200_000 });
}

/** Native Solana USDC deposit directly into Phoenix cross-margin collateral (`buildDepositIxs`). */
export async function depositUsdcToPhoenix(args: {
  client: PhoenixClient;
  sendIxs: SendIxsFn;
  authority: string;
  amountUsdc: number;
}): Promise<string> {
  const microUsdc = BigInt(Math.floor(args.amountUsdc * 1_000_000));
  if (microUsdc <= 0n) throw new Error("Enter a positive USDC amount.");
  const built = await args.client.ixs.buildDepositIxs({
    authority: args.authority as never,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
    amount: microUsdc,
  });
  return args.sendIxs(built.instructions, { computeUnits: 250_000 });
}

/** Native Solana USDC withdrawal from Phoenix cross-margin collateral (`buildWithdrawIxs`). */
export async function withdrawUsdcFromPhoenix(args: {
  client: PhoenixClient;
  sendIxs: SendIxsFn;
  authority: string;
  amountUsdc: number;
}): Promise<string> {
  const microUsdc = BigInt(Math.floor(args.amountUsdc * 1_000_000));
  if (microUsdc <= 500_000n) throw new Error("Amount must exceed the 0.50 USDC withdrawal fee.");
  const built = await args.client.ixs.buildWithdrawIxs({
    authority: args.authority as never,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
    amount: microUsdc,
  });
  return args.sendIxs(built.instructions, { computeUnits: 300_000 });
}
