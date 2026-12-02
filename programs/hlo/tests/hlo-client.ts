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

export const HLO_PROGRAM_ID = address("DWLhbQ761JnKRogV9fuRfJ9uv5tPBWTPp1k1xiH57SZ6");
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID = address("BPFLoaderUpgradeab1e11111111111111111111111");

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);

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

export async function findConfigPda(programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("config")] }))[0];
}

export async function findMintPda(programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("hlo_mint")] }))[0];
}

export async function findStakeVaultPda(programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake_vault")] }))[0];
}

export async function findRewardVaultPda(programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("reward_vault")] }))[0];
}

export async function findClaimPda(user: Address, programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("claim"), enc.encode(user)] }))[0];
}

export async function findStakePda(user: Address, programId: Address = HLO_PROGRAM_ID) {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake"), enc.encode(user)] }))[0];
}

export async function findProgramDataPda(programId: Address = HLO_PROGRAM_ID) {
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

export interface GlobalConfigData {
  authority: Address;
  poster: Address;
  treasury: Address;
  hloMint: Address;
  stakeVault: Address;
  rewardVault: Address;
  launchTime: bigint;
  hasSettled: boolean;
  paused: boolean;
  latestMinute: bigint;
  latestSlot: bigint;
  latestRoot: Uint8Array;
  latestTotalEntitled: bigint;
  totalClaimedGross: bigint;
  totalPaid: bigint;
  totalRefined: bigint;
  totalBurned: bigint;
  totalStaked: bigint;
  accPerShare: bigint;
  undrippedRewards: bigint;
  rewardBalance: bigint;
  lastDripTs: bigint;
}

export function decodeGlobalConfig(data: Uint8Array): GlobalConfigData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8; // skip 8-byte Anchor discriminator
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
  const i64 = () => {
    const x = v.getBigInt64(o, true);
    o += 8;
    return x;
  };
  const u128 = () => {
    const lo = v.getBigUint64(o, true);
    const hi = v.getBigUint64(o + 8, true);
    o += 16;
    return lo + (hi << 64n);
  };
  const authority = pub();
  const poster = pub();
  const treasury = pub();
  const hloMint = pub();
  const stakeVault = pub();
  const rewardVault = pub();
  const launchTime = i64();
  const hasSettled = data[o++] === 1;
  const paused = data[o++] === 1;
  const latestMinute = u64();
  const latestSlot = u64();
  const latestRoot = data.slice(o, o + 32);
  o += 32;
  const latestTotalEntitled = u64();
  const totalClaimedGross = u64();
  const totalPaid = u64();
  const totalRefined = u64();
  const totalBurned = u64();
  const totalStaked = u64();
  const accPerShare = u128();
  const undrippedRewards = u64();
  const rewardBalance = u64();
  const lastDripTs = i64();
  return {
    authority,
    poster,
    treasury,
    hloMint,
    stakeVault,
    rewardVault,
    launchTime,
    hasSettled,
    paused,
    latestMinute,
    latestSlot,
    latestRoot,
    latestTotalEntitled,
    totalClaimedGross,
    totalPaid,
    totalRefined,
    totalBurned,
    totalStaked,
    accPerShare,
    undrippedRewards,
    rewardBalance,
    lastDripTs,
  };
}

export async function buildInitializeIx(args: {
  authority: Address;
  poster: Address;
  treasury: Address;
  launchTime: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, stakeVault, rewardVault, programData] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findStakeVaultPda(pid),
    findRewardVaultPda(pid),
    findProgramDataPda(pid),
  ]);
  const treasuryHloAta = await findAta(args.treasury, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.authority, role: AccountRole.WRITABLE_SIGNER },
      { address: args.poster, role: AccountRole.READONLY },
      { address: args.treasury, role: AccountRole.READONLY },
      { address: pid, role: AccountRole.READONLY },
      { address: programData, role: AccountRole.READONLY },
      { address: config, role: AccountRole.WRITABLE },
      { address: hloMint, role: AccountRole.WRITABLE },
      { address: stakeVault, role: AccountRole.WRITABLE },
      { address: rewardVault, role: AccountRole.WRITABLE },
      { address: treasuryHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("initialize"), i64Le(args.launchTime)),
  };
}

export async function buildSettleCheckpointIx(args: {
  poster: Address;
  throughMinute: bigint;
  refSlot: bigint;
  root: Uint8Array;
  totalEntitled: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const config = await findConfigPda(pid);
  return {
    programAddress: pid,
    accounts: [
      { address: args.poster, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(
      anchorDisc("settle_checkpoint"),
      u64Le(args.throughMinute),
      u64Le(args.refSlot),
      args.root,
      u64Le(args.totalEntitled),
    ),
  };
}

export async function buildClaimIx(args: {
  user: Address;
  entitlement: bigint;
  proof: Uint8Array[];
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, userClaim] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findClaimPda(args.user, pid),
  ]);
  const userHloAta = await findAta(args.user, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: hloMint, role: AccountRole.WRITABLE },
      { address: userClaim, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(
      anchorDisc("claim"),
      u64Le(args.entitlement),
      u32Le(args.proof.length),
      ...args.proof,
    ),
  };
}

export async function buildStakeIx(args: {
  user: Address;
  amount: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, stakeVault, userStake] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findStakeVaultPda(pid),
    findStakePda(args.user, pid),
  ]);
  const userHloAta = await findAta(args.user, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: stakeVault, role: AccountRole.WRITABLE },
      { address: userStake, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("stake"), u64Le(args.amount)),
  };
}

export async function buildUnstakeIx(args: {
  user: Address;
  amount: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, stakeVault, userStake] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findStakeVaultPda(pid),
    findStakePda(args.user, pid),
  ]);
  const userHloAta = await findAta(args.user, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: stakeVault, role: AccountRole.WRITABLE },
      { address: userStake, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("unstake"), u64Le(args.amount)),
  };
}

export async function buildClaimStakingRewardsIx(args: {
  user: Address;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, rewardVault, userStake] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findRewardVaultPda(pid),
    findStakePda(args.user, pid),
  ]);
  const userHloAta = await findAta(args.user, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: rewardVault, role: AccountRole.WRITABLE },
      { address: userStake, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: anchorDisc("claim_staking_rewards"),
  };
}

export async function buildRecordBuybackIx(args: {
  payer: Address;
  amount: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const [config, hloMint, rewardVault] = await Promise.all([
    findConfigPda(pid),
    findMintPda(pid),
    findRewardVaultPda(pid),
  ]);
  const payerHloAta = await findAta(args.payer, hloMint);
  return {
    programAddress: pid,
    accounts: [
      { address: args.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: hloMint, role: AccountRole.WRITABLE },
      { address: rewardVault, role: AccountRole.WRITABLE },
      { address: payerHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("record_buyback"), u64Le(args.amount)),
  };
}

export async function buildSetPausedIx(args: {
  authority: Address;
  paused: boolean;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const config = await findConfigPda(pid);
  return {
    programAddress: pid,
    accounts: [
      { address: args.authority, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(anchorDisc("set_paused"), new Uint8Array([args.paused ? 1 : 0])),
  };
}

export async function buildSetPosterIx(args: {
  authority: Address;
  newPoster: Address;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? HLO_PROGRAM_ID;
  const config = await findConfigPda(pid);
  return {
    programAddress: pid,
    accounts: [
      { address: args.authority, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(anchorDisc("set_poster"), new Uint8Array(enc.encode(args.newPoster))),
  };
}
