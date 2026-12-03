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
  decodeBase64Bytes,
  decodeSplTokenAmount,
  findAta,
  i64Le,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  u64Le,
} from "./hloProgram";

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
export const BET_ACTION_CU = 240_000;

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const utf8Dec = new TextDecoder();

const BET_DISC_B58 = base58.encode(anchorAccountDisc("Bet"));
const POS_DISC_B58 = base58.encode(anchorAccountDisc("Position"));

export type BetSideLabel = "yes" | "no";
export type BetStatusLabel = "open" | "locked" | "proposed" | "disputed" | "settled" | "refunded";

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

export interface BetPositionData {
  pubkey?: Address;
  betId: bigint;
  user: Address;
  side: number;
  amount: bigint;
  claimed: boolean;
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
}

export async function findBetsConfigPda(programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bets_config")] }))[0];
}

export async function findBetPda(betId: bigint, programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet"), u64Le(betId)] }))[0];
}

export async function findBetVaultPda(betId: bigint, programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet_vault"), u64Le(betId)] }))[0];
}

export async function findPositionPda(betId: bigint, user: Address, programId: Address): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: programId,
      seeds: [utf8("pos"), u64Le(betId), enc.encode(user)],
    })
  )[0];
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
  return {
    authority: pub(),
    settler: pub(),
    feeRecipient: pub(),
    usdcMint: pub(),
    nextBetId: u64(),
    minStakeUsdc: u64(),
    paused: data[o++] === 1,
    bump: data[o++],
  };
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
  };
}

export function decodePosition(pubkey: Address, data: Uint8Array): BetPositionData {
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
  return { pubkey, betId, user, side, amount, claimed };
}

export function betStatusLabel(status: number): BetStatusLabel {
  switch (status) {
    case STATUS_OPEN:
      return "open";
    case STATUS_LOCKED:
      return "locked";
    case STATUS_PROPOSED:
      return "proposed";
    case STATUS_DISPUTED:
      return "disputed";
    case STATUS_SETTLED:
      return "settled";
    case STATUS_REFUNDED:
      return "refunded";
    default:
      return "open";
  }
}

export function isBetRefundEligible(bet: BetAccountData, nowSec: bigint): boolean {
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

export async function fetchBetsConfig(rpcUrl: string, programId: string): Promise<BetsConfigData | null> {
  const rpc = createSolanaRpc(rpcUrl);
  const pda = await findBetsConfigPda(address(programId));
  const res = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  if (!res.value) return null;
  return decodeBetsConfig(decodeBase64Bytes(res.value.data[0]));
}

export async function fetchBetByIdRpc(
  rpcUrl: string,
  programId: string,
  betId: bigint,
): Promise<BetAccountData | null> {
  const rpc = createSolanaRpc(rpcUrl);
  const pda = await findBetPda(betId, address(programId));
  const res = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  if (!res.value) return null;
  return decodeBet(pda, decodeBase64Bytes(res.value.data[0]));
}

export async function fetchPositionRpc(
  rpcUrl: string,
  programId: string,
  betId: bigint,
  user: string,
): Promise<BetPositionData | null> {
  const rpc = createSolanaRpc(rpcUrl);
  const pda = await findPositionPda(betId, address(user), address(programId));
  const res = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  if (!res.value) return null;
  return decodePosition(pda, decodeBase64Bytes(res.value.data[0]));
}

export async function fetchBetPositionsRpc(
  rpcUrl: string,
  programId: string,
  betId: bigint,
): Promise<BetPositionData[]> {
  const rpc = createSolanaRpc(rpcUrl);
  const betIdB58 = base58.encode(u64Le(betId));
  const res = await rpc
    .getProgramAccounts(address(programId), {
      encoding: "base64",
      commitment: "confirmed",
      filters: [
        { memcmp: { offset: 0n, bytes: POS_DISC_B58 as never, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: betIdB58 as never, encoding: "base58" } },
      ],
    })
    .send();
  return res.map((acc) => decodePosition(acc.pubkey, decodeBase64Bytes(acc.account.data[0])));
}

export async function fetchAllBetsRpc(
  rpcUrl: string,
  programId: string,
): Promise<{ bets: BetAccountData[]; positionsByBet: Map<bigint, BetPositionData[]> }> {
  const rpc = createSolanaRpc(rpcUrl);
  const pid = address(programId);
  const [betAccs, posAccs] = await Promise.all([
    rpc
      .getProgramAccounts(pid, {
        encoding: "base64",
        commitment: "confirmed",
        filters: [{ memcmp: { offset: 0n, bytes: BET_DISC_B58 as never, encoding: "base58" } }],
      })
      .send(),
    rpc
      .getProgramAccounts(pid, {
        encoding: "base64",
        commitment: "confirmed",
        filters: [{ memcmp: { offset: 0n, bytes: POS_DISC_B58 as never, encoding: "base58" } }],
      })
      .send(),
  ]);
  const bets = betAccs
    .map((acc) => decodeBet(acc.pubkey, decodeBase64Bytes(acc.account.data[0])))
    .sort((a, b) => Number(b.betId - a.betId));
  const positionsByBet = new Map<bigint, BetPositionData[]>();
  for (const acc of posAccs) {
    const pos = decodePosition(acc.pubkey, decodeBase64Bytes(acc.account.data[0]));
    let list = positionsByBet.get(pos.betId);
    if (!list) positionsByBet.set(pos.betId, (list = []));
    list.push(pos);
  }
  return { bets, positionsByBet };
}

export async function fetchUserUsdcBalance(rpcUrl: string, user: string, usdcMint: string): Promise<bigint> {
  const rpc = createSolanaRpc(rpcUrl);
  const ata = await findAta(address(user), address(usdcMint));
  const info = await rpc.getAccountInfo(ata, { encoding: "base64", commitment: "confirmed" }).send();
  if (!info.value) return 0n;
  return decodeSplTokenAmount(decodeBase64Bytes(info.value.data[0]));
}

export async function buildCreateBetIx(args: {
  creator: Address;
  usdcMint: Address;
  programId: Address;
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
}): Promise<Instruction> {
  const [config, bet, escrowVault, creatorPosition, creatorUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.nextBetId, args.programId),
    findBetVaultPda(args.nextBetId, args.programId),
    findPositionPda(args.nextBetId, args.creator, args.programId),
    findAta(args.creator, args.usdcMint),
  ]);
  const refs = args.referees ?? [];
  const padded: [Address, Address, Address] = [
    refs[0] ?? ZERO_ADDRESS,
    refs[1] ?? ZERO_ADDRESS,
    refs[2] ?? ZERO_ADDRESS,
  ];
  return {
    programAddress: args.programId,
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
      new Uint8Array(enc.encode(padded[0])),
      new Uint8Array(enc.encode(padded[1])),
      new Uint8Array(enc.encode(padded[2])),
      new Uint8Array([refs.length]),
    ),
  };
}

export async function buildJoinBetIx(args: {
  user: Address;
  usdcMint: Address;
  programId: Address;
  betId: bigint;
  side: number;
  amount: bigint;
}): Promise<Instruction> {
  const [config, bet, escrowVault, position, userUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findPositionPda(args.betId, args.user, args.programId),
    findAta(args.user, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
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

export async function buildProposeOutcomeIx(args: {
  proposer: Address;
  programId: Address;
  betId: bigint;
  outcome: number;
  proofUrl?: string;
}): Promise<Instruction> {
  const [bet, proposerPosition] = await Promise.all([
    findBetPda(args.betId, args.programId),
    findPositionPda(args.betId, args.proposer, args.programId),
  ]);
  return {
    programAddress: args.programId,
    accounts: [
      { address: args.proposer, role: AccountRole.READONLY_SIGNER },
      { address: bet, role: AccountRole.WRITABLE },
      { address: proposerPosition, role: AccountRole.READONLY },
    ],
    data: concatBytes(
      anchorDisc("propose_outcome"),
      u64Le(args.betId),
      new Uint8Array([args.outcome]),
      borshString(args.proofUrl ?? ""),
    ),
  };
}

export async function buildRespondOutcomeIx(args: {
  responder: Address;
  feeRecipient: Address;
  usdcMint: Address;
  programId: Address;
  betId: bigint;
  agree: boolean;
}): Promise<Instruction> {
  const [config, bet, responderPosition, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findPositionPda(args.betId, args.responder, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
    accounts: [
      { address: args.responder, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: responderPosition, role: AccountRole.READONLY },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("respond_outcome"), u64Le(args.betId), new Uint8Array([args.agree ? 1 : 0])),
  };
}

export async function buildFinalizeSilenceForfeitIx(args: {
  feeRecipient: Address;
  usdcMint: Address;
  programId: Address;
  betId: bigint;
}): Promise<Instruction> {
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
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

export async function buildRefereeVoteIx(args: {
  referee: Address;
  feeRecipient: Address;
  usdcMint: Address;
  programId: Address;
  betId: bigint;
  outcome: number;
}): Promise<Instruction> {
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
    accounts: [
      { address: args.referee, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: escrowVault, role: AccountRole.WRITABLE },
      { address: feeRecipientUsdcAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("referee_vote"), u64Le(args.betId), new Uint8Array([args.outcome])),
  };
}

export async function buildTriggerRefundIx(args: {
  feeRecipient: Address;
  usdcMint: Address;
  programId: Address;
  betId: bigint;
}): Promise<Instruction> {
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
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
  programId: Address;
  betId: bigint;
}): Promise<Instruction> {
  const [config, bet, escrowVault, position, recipientUsdcAta] = await Promise.all([
    findBetsConfigPda(args.programId),
    findBetPda(args.betId, args.programId),
    findBetVaultPda(args.betId, args.programId),
    findPositionPda(args.betId, args.recipient, args.programId),
    findAta(args.recipient, args.usdcMint),
  ]);
  return {
    programAddress: args.programId,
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
