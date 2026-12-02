import { sha256 } from "@noble/hashes/sha2.js";
import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";

export const BETS_PROGRAM_ID = address("BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK");
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID = address("BPFLoaderUpgradeab1e11111111111111111111111");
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

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const utf8Dec = new TextDecoder();

export function anchorDisc(name: string): Uint8Array {
  return sha256(utf8(`global:${name}`)).slice(0, 8);
}

function u64Le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

function i64Le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, v, true);
  return b;
}

function u32Le(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

function borshString(s: string): Uint8Array {
  const bytes = utf8(s);
  return concatBytes(u32Le(bytes.length), bytes);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export async function findBetsConfigPda(programId: Address = BETS_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bets_config")] }))[0];
}

export async function findBetPda(betId: bigint, programId: Address = BETS_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet"), u64Le(betId)] }))[0];
}

export async function findBetVaultPda(betId: bigint, programId: Address = BETS_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("bet_vault"), u64Le(betId)] }))[0];
}

export async function findPositionPda(betId: bigint, user: Address, programId: Address = BETS_PROGRAM_ID) {
  return (
    await getProgramDerivedAddress({
      programAddress: programId,
      seeds: [utf8("pos"), u64Le(betId), enc.encode(user)],
    })
  )[0];
}

export async function findProgramDataPda(programId: Address = BETS_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: BPF_LOADER_UPGRADEABLE_ID, seeds: [enc.encode(programId)] }))[0];
}

export async function findAta(owner: Address, mint: Address): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
      seeds: [enc.encode(owner), enc.encode(TOKEN_PROGRAM_ID), enc.encode(mint)],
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

export interface BetData {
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

export function decodeBet(data: Uint8Array): BetData {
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

export async function buildInitializeBetsIx(args: {
  authority: Address;
  settler: Address;
  feeRecipient: Address;
  usdcMint: Address;
  minStakeUsdc: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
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

export interface CreateBetArgs {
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
}

export async function buildCreateBetIx(args: CreateBetArgs): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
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
  const pid = args.programId ?? BETS_PROGRAM_ID;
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
    data: concatBytes(
      anchorDisc("join_bet"),
      u64Le(args.betId),
      new Uint8Array([args.side]),
      u64Le(args.amount),
    ),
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
  const pid = args.programId ?? BETS_PROGRAM_ID;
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

export async function buildProposeOutcomeIx(args: {
  proposer: Address;
  betId: bigint;
  outcome: number;
  proofUrl?: string;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
  const [bet, proposerPosition] = await Promise.all([
    findBetPda(args.betId, pid),
    findPositionPda(args.betId, args.proposer, pid),
  ]);
  return {
    programAddress: pid,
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
  betId: bigint;
  agree: boolean;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
  const [config, bet, responderPosition, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findPositionPda(args.betId, args.responder, pid),
    findBetVaultPda(args.betId, pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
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
  betId: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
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

export async function buildRefereeVoteIx(args: {
  referee: Address;
  feeRecipient: Address;
  usdcMint: Address;
  betId: bigint;
  outcome: number;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
  const [config, bet, escrowVault, feeRecipientUsdcAta] = await Promise.all([
    findBetsConfigPda(pid),
    findBetPda(args.betId, pid),
    findBetVaultPda(args.betId, pid),
    findAta(args.feeRecipient, args.usdcMint),
  ]);
  return {
    programAddress: pid,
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
  betId: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? BETS_PROGRAM_ID;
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
  const pid = args.programId ?? BETS_PROGRAM_ID;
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

// Raw SPL / System helpers for localnet tests (zero extra deps)
export function buildSystemCreateAccountIx(args: {
  payer: Address;
  newAccount: Address;
  lamports: bigint;
  space: bigint;
  owner: Address;
}): Instruction {
  return {
    programAddress: SYSTEM_PROGRAM_ID,
    accounts: [
      { address: args.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: args.newAccount, role: AccountRole.WRITABLE_SIGNER },
    ],
    data: concatBytes(u32Le(0), u64Le(args.lamports), u64Le(args.space), new Uint8Array(enc.encode(args.owner))),
  };
}

export function buildInitializeMint2Ix(args: {
  mint: Address;
  decimals: number;
  mintAuthority: Address;
}): Instruction {
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [{ address: args.mint, role: AccountRole.WRITABLE }],
    data: concatBytes(
      new Uint8Array([20, args.decimals]),
      new Uint8Array(enc.encode(args.mintAuthority)),
      new Uint8Array([0]), // COption::None freeze authority
    ),
  };
}

export async function buildCreateAtaIdempotentIx(args: {
  payer: Address;
  owner: Address;
  mint: Address;
}): Promise<Instruction> {
  const ata = await findAta(args.owner, args.mint);
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      { address: args.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: args.owner, role: AccountRole.READONLY },
      { address: args.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]), // CreateIdempotent
  };
}

export async function buildMintToIx(args: {
  mint: Address;
  owner: Address;
  mintAuthority: Address;
  amount: bigint;
}): Promise<Instruction> {
  const ata = await findAta(args.owner, args.mint);
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [
      { address: args.mint, role: AccountRole.WRITABLE },
      { address: ata, role: AccountRole.WRITABLE },
      { address: args.mintAuthority, role: AccountRole.READONLY_SIGNER },
    ],
    data: concatBytes(new Uint8Array([7]), u64Le(args.amount)),
  };
}
