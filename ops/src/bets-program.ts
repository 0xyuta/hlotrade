import { base58 } from "@scure/base";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import {
  anchorAccountDisc,
  anchorDisc,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  borshString,
  concatBytes,
  findAta,
  findProgramDataPda,
  i64Le,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  u64Le,
} from "./hlo-program.js";
import { withRateLimitRetry } from "./seed.js";

export const DEFAULT_BETS_PROGRAM_ID = address("BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK");
export const ZERO_ADDRESS = address("11111111111111111111111111111111");

export const FORMAT_DUEL_1V1 = 0;
export const FORMAT_GROUP_POT = 1;

export const MODE_PHOENIX_PRICE = 0;
export const MODE_CUSTOM_REFEREE = 1;

export const COMP_GTE = 0;
export const COMP_LT = 1;

export const SIDE_NONE = 0;
export const SIDE_YES = 1;
export const SIDE_NO = 2;

export const STATUS_OPEN = 0;
export const STATUS_LOCKED = 1;
export const STATUS_PROPOSED = 2;
export const STATUS_DISPUTED = 3;
export const STATUS_SETTLED = 4;
export const STATUS_REFUNDED = 5;

export const MAX_FORFEIT_WINDOW_SECS = 7 * 86_400;

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const utf8Dec = new TextDecoder();

const BET_DISC_B58 = base58.encode(anchorAccountDisc("Bet"));
const POS_DISC_B58 = base58.encode(anchorAccountDisc("Position"));

export async function findBetsConfigPda(programId: Address = DEFAULT_BETS_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bets_config")] }))[0];
}

export async function findBetPda(betId: bigint, programId: Address = DEFAULT_BETS_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet"), u64Le(betId)] }))[0];
}

export async function findBetVaultPda(betId: bigint, programId: Address = DEFAULT_BETS_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet_vault"), u64Le(betId)] }))[0];
}

export async function findPositionPda(
  betId: bigint,
  user: Address,
  programId: Address = DEFAULT_BETS_PROGRAM_ID,
): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: programId,
      seeds: [utf8("pos"), u64Le(betId), enc.encode(user)],
    })
  )[0];
}

export interface BetsConfigData {
  authority: Address;
  settler: Address;
  feeRecipient: Address;
  usdcMint: Address;
  nextBetId: bigint;
  minStakeUsdc: bigint;
  paused: boolean;
  bump: number;
}

export interface BetAccountData {
  pubkey: Address;
  betId: bigint;
  creator: Address;
  format: number;
  mode: number;
  status: number;
  escrowVault: Address;
  title: string;
  marketSymbol: string;
  targetPrice1e6: bigint;
  comparator: number;
  settledPrice1e6: bigint;
  settledPriceTs: bigint;
  duelStake: bigint;
  lockTime: bigint;
  expiryTime: bigint;
  forfeitWindowSecs: bigint;
  refereeTimeoutSecs: bigint;
  referees: [Address, Address, Address];
  refereeCount: number;
  refereeVotes: [number, number, number];
  yesTotal: bigint;
  noTotal: bigint;
  yesCount: number;
  noCount: number;
  duelCounterparty: Address;
  creatorSide: number;
  proposedOutcome: number;
  proposer: Address;
  proposerSide: number;
  proposedAt: bigint;
  disputedAt: bigint;
  proofUrl: string;
  winningSide: number;
  settledAt: bigint;
  feeCollected: bigint;
  payoutPool: bigint;
  totalPaidOut: bigint;
  claimedWinningStake: bigint;
  bump: number;
  vaultBump: number;
}

export interface PositionAccountData {
  pubkey: Address;
  betId: bigint;
  user: Address;
  side: number;
  amount: bigint;
  claimed: boolean;
  bump: number;
}

export function decodeBetsConfig(data: Uint8Array): BetsConfigData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const pub = () => {
    const a = dec.decode(data.subarray(o, o + 32));
    o += 32;
    return a;
  };
  const u64 = () => {
    const x = v.getBigUint64(o, true);
    o += 8;
    return x;
  };
  const authority = pub();
  const settler = pub();
  const feeRecipient = pub();
  const usdcMint = pub();
  const nextBetId = u64();
  const minStakeUsdc = u64();
  const paused = data[o++] === 1;
  const bump = data[o++];
  return { authority, settler, feeRecipient, usdcMint, nextBetId, minStakeUsdc, paused, bump };
}

export function decodeBet(pubkey: Address, data: Uint8Array): BetAccountData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const pub = () => {
    const a = dec.decode(data.subarray(o, o + 32));
    o += 32;
    return a;
  };
  const u8 = () => data[o++];
  const u32 = () => {
    const x = v.getUint32(o, true);
    o += 4;
    return x;
  };
  const u64 = () => {
    const x = v.getBigUint64(o, true);
    o += 8;
    return x;
  };
  const i64 = () => {
    const x = v.getBigInt64(o, true);
    o += 8;
    return x;
  };
  const str = () => {
    const len = u32();
    const s = utf8Dec.decode(data.subarray(o, o + len));
    o += len;
    return s;
  };
  const betId = u64();
  const creator = pub();
  const format = u8();
  const mode = u8();
  const status = u8();
  const escrowVault = pub();
  const title = str();
  const marketSymbol = str();
  const targetPrice1e6 = u64();
  const comparator = u8();
  const settledPrice1e6 = u64();
  const settledPriceTs = i64();
  const duelStake = u64();
  const lockTime = i64();
  const expiryTime = i64();
  const forfeitWindowSecs = i64();
  const refereeTimeoutSecs = i64();
  const referees: [Address, Address, Address] = [pub(), pub(), pub()];
  const refereeCount = u8();
  const refereeVotes: [number, number, number] = [u8(), u8(), u8()];
  const yesTotal = u64();
  const noTotal = u64();
  const yesCount = u32();
  const noCount = u32();
  const duelCounterparty = pub();
  const creatorSide = u8();
  const proposedOutcome = u8();
  const proposer = pub();
  const proposerSide = u8();
  const proposedAt = i64();
  const disputedAt = i64();
  const proofUrl = str();
  const winningSide = u8();
  const settledAt = i64();
  const feeCollected = u64();
  const payoutPool = u64();
  const totalPaidOut = u64();
  const claimedWinningStake = u64();
  const bump = u8();
  const vaultBump = u8();
  return {
    pubkey,
    betId,
    creator,
    format,
    mode,
    status,
    escrowVault,
    title,
    marketSymbol,
    targetPrice1e6,
    comparator,
    settledPrice1e6,
    settledPriceTs,
    duelStake,
    lockTime,
    expiryTime,
    forfeitWindowSecs,
    refereeTimeoutSecs,
    referees,
    refereeCount,
    refereeVotes,
    yesTotal,
    noTotal,
    yesCount,
    noCount,
    duelCounterparty,
    creatorSide,
    proposedOutcome,
    proposer,
    proposerSide,
    proposedAt,
    disputedAt,
    proofUrl,
    winningSide,
    settledAt,
    feeCollected,
    payoutPool,
    totalPaidOut,
    claimedWinningStake,
    bump,
    vaultBump,
  };
}

export function decodePosition(pubkey: Address, data: Uint8Array): PositionAccountData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const betId = v.getBigUint64(o, true);
  o += 8;
  const user = dec.decode(data.subarray(o, o + 32));
  o += 32;
  const side = data[o++];
  const amount = v.getBigUint64(o, true);
  o += 8;
  const claimed = data[o++] === 1;
  const bump = data[o++];
  return { pubkey, betId, user, side, amount, claimed, bump };
}

export async function fetchBetsConfig(
  rpc: ReturnType<typeof createSolanaRpc>,
  programId: Address = DEFAULT_BETS_PROGRAM_ID,
): Promise<BetsConfigData> {
  const pda = await findBetsConfigPda(programId);
  const info = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  if (!info.value) throw new Error(`BetsConfig account ${pda} not initialized`);
  return decodeBetsConfig(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
}

/**
 * Fetches all on-chain `Bet` and `Position` PDAs in 2 Anchor-discriminator-filtered `getProgramAccounts`
 * calls so the worker is 100% restart-resilient and never misses a settled bet or position.
 */
export async function fetchAllBetsAndPositions(
  rpc: ReturnType<typeof createSolanaRpc>,
  programId: Address = DEFAULT_BETS_PROGRAM_ID,
): Promise<{
  bets: BetAccountData[];
  positionsByBet: Map<bigint, PositionAccountData[]>;
}> {
  const [betAccounts, posAccounts] = await Promise.all([
    withRateLimitRetry(() =>
      rpc
        .getProgramAccounts(programId, {
          encoding: "base64",
          commitment: "confirmed",
          filters: [{ memcmp: { offset: 0n, bytes: BET_DISC_B58 as never, encoding: "base58" } }],
        })
        .send(),
    ),
    withRateLimitRetry(() =>
      rpc
        .getProgramAccounts(programId, {
          encoding: "base64",
          commitment: "confirmed",
          filters: [{ memcmp: { offset: 0n, bytes: POS_DISC_B58 as never, encoding: "base58" } }],
        })
        .send(),
    ),
  ]);

  const bets = betAccounts
    .map((acc) => decodeBet(acc.pubkey, new Uint8Array(Buffer.from(acc.account.data[0], "base64"))))
    .sort((a, b) => (a.betId < b.betId ? -1 : a.betId > b.betId ? 1 : 0));

  const positionsByBet = new Map<bigint, PositionAccountData[]>();
  for (const acc of posAccounts) {
    const pos = decodePosition(acc.pubkey, new Uint8Array(Buffer.from(acc.account.data[0], "base64")));
    let list = positionsByBet.get(pos.betId);
    if (!list) positionsByBet.set(pos.betId, (list = []));
    list.push(pos);
  }
  for (const list of positionsByBet.values()) {
    list.sort((a, b) => (a.user < b.user ? -1 : a.user > b.user ? 1 : 0));
  }

  return { bets, positionsByBet };
}

export function isRefundEligible(bet: BetAccountData, nowSec: bigint): boolean {
  if (bet.status === STATUS_SETTLED || bet.status === STATUS_REFUNDED) return false;
  const oneSidedPastLock =
    bet.status === STATUS_OPEN && nowSec >= bet.lockTime && (bet.yesTotal === 0n || bet.noTotal === 0n);
  const refereeGhosted =
    bet.mode === MODE_CUSTOM_REFEREE &&
    bet.status === STATUS_DISPUTED &&
    nowSec >= bet.disputedAt + bet.refereeTimeoutSecs;
  const unproposedTimeout =
    bet.mode === MODE_CUSTOM_REFEREE &&
    (bet.status === STATUS_OPEN || bet.status === STATUS_LOCKED) &&
    nowSec >= bet.expiryTime + bet.forfeitWindowSecs + bet.refereeTimeoutSecs;
  const priceSettlerGhosted =
    bet.mode === MODE_PHOENIX_PRICE &&
    (bet.status === STATUS_OPEN || bet.status === STATUS_LOCKED) &&
    nowSec >= bet.expiryTime + BigInt(MAX_FORFEIT_WINDOW_SECS);
  return oneSidedPastLock || refereeGhosted || unproposedTimeout || priceSettlerGhosted;
}

export async function buildInitializeBetsIx(args: {
  authority: Address;
  settler: Address;
  feeRecipient: Address;
  usdcMint: Address;
  minStakeUsdc: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, programData, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findProgramDataPda(pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: args.authority, role: AccountRole.WRITABLE_SIGNER },
      { address: args.settler, role: AccountRole.READONLY },
      { address: args.feeRecipient, role: AccountRole.READONLY },
      { address: args.usdcMint, role: AccountRole.READONLY },
      { address: pid, role: AccountRole.READONLY },
      { address: programData, role: AccountRole.READONLY },
      { address: config, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("initialize_bets"), u64Le(args.minStakeUsdc)),
  };
}

export async function buildCreateBetIx(args: {
  creator: Address;
  usdcMint: Address;
  nextBetId: bigint;
  format: number;
  mode: number;
  creatorSide: number;
  stake: bigint;
  title: string;
  marketSymbol?: string;
  targetPrice1e6?: bigint;
  comparator?: number;
  lockTime: bigint;
  expiryTime: bigint;
  forfeitWindowSecs?: bigint;
  refereeTimeoutSecs?: bigint;
  referees?: Address[];
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, creatorPosition, creatorUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.nextBetId, pid),
    findBetVaultPda(args.nextBetId, pid),
    findPositionPda(args.nextBetId, args.creator, pid),
    findAta(args.creator, args.usdcMint),
  ]);
  const refs = args.referees ?? [];
  const paddedRefs: [Address, Address, Address] = [
    refs[0] ?? ZERO_ADDRESS,
    refs[1] ?? ZERO_ADDRESS,
    refs[2] ?? ZERO_ADDRESS,
  ];
  return {
    programAddress: pid,
    accounts: [
      { address: args.creator, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: args.usdcMint, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: creatorPosition, role: AccountRole.WRITABLE },
      { address: creatorUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(
      anchorDisc("create_bet"),
      new Uint8Array([args.format, args.mode, args.creatorSide]),
      u64Le(args.stake),
      borshString(args.title),
      borshString(args.marketSymbol ?? ""),
      u64Le(args.targetPrice1e6 ?? 0n),
      new Uint8Array([args.comparator ?? COMP_GTE]),
      i64Le(args.lockTime),
      i64Le(args.expiryTime),
      i64Le(args.forfeitWindowSecs ?? 0n),
      i64Le(args.refereeTimeoutSecs ?? 0n),
      new Uint8Array(enc.encode(paddedRefs[0])),
      new Uint8Array(enc.encode(paddedRefs[1])),
      new Uint8Array(enc.encode(paddedRefs[2])),
      new Uint8Array([refs.length]),
    ),
  };
}

export async function buildJoinBetIx(args: {
  user: Address;
  usdcMint: Address;
  betId: bigint;
  side: number;
  amount: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, position, userUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findPositionPda(args.betId, args.user, pid),
    findAta(args.user, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: position, role: AccountRole.WRITABLE },
      { address: userUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("join_bet"), u64Le(args.betId), new Uint8Array([args.side]), u64Le(args.amount)),
  };
}

export async function buildSettlePriceBetIx(args: {
  settler: Address;
  feeRecipient: Address;
  usdcMint: Address;
  betId: bigint;
  markPrice1e6: bigint;
  priceTs: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: args.settler, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(
      anchorDisc("settle_price_bet"),
      u64Le(args.betId),
      u64Le(args.markPrice1e6),
      i64Le(args.priceTs),
    ),
  };
}

export async function buildFinalizeSilenceForfeitIx(args: {
  feeRecipient: Address;
  usdcMint: Address;
  betId: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("finalize_silence_forfeit"), u64Le(args.betId)),
  };
}

export async function buildTriggerRefundIx(args: {
  feeRecipient: Address;
  usdcMint: Address;
  betId: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("trigger_refund"), u64Le(args.betId)),
  };
}

export async function buildClaimPayoutIx(args: {
  payer: Address;
  recipient: Address;
  usdcMint: Address;
  betId: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_BETS_PROGRAM_ID;
  const [config, bet, escrowVault, position, recipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findPositionPda(args.betId, args.recipient, pid),
    findAta(args.recipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
    accounts: [
      { address: args.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: args.recipient, role: AccountRole.READONLY },
      { address: config, role: AccountRole.READONLY },
      { address: args.usdcMint, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: position, role: AccountRole.WRITABLE },
      { address: recipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("claim_payout"), u64Le(args.betId)),
  };
}
