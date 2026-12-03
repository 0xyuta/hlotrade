import { bytesToHex32, hex32ToBytes, type Hash32 } from "@hlo/calc";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getAddressDecoder,
  getAddressEncoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import type { SolanaCluster } from "../config/validate";

export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");

export const DRIP_SECONDS = 86_400n;
export const ACC_PRECISION = 1_000_000_000_000_000_000n; // 1e18

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const b64Enc = getBase64Encoder();
const utf8 = (s: string) => new TextEncoder().encode(s);

export function anchorDisc(name: string): Uint8Array {
  return sha256(utf8(`global:${name}`)).slice(0, 8);
}

export function anchorAccountDisc(name: string): Uint8Array {
  return sha256(utf8(`account:${name}`)).slice(0, 8);
}

export function u64Le(v: bigint): Uint8Array {
  if (v < 0n || v > (1n << 64n) - 1n) throw new Error(`u64 out of range: ${v}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

export function i64Le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, v, true);
  return b;
}

export function u32Le(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

export function borshString(s: string): Uint8Array {
  const bytes = utf8(s);
  return concatBytes(u32Le(bytes.length), bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  return new Uint8Array(b64Enc.encode(b64));
}

export async function findConfigPda(programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("config")] }))[0];
}

export async function findMintPda(programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("hlo_mint")] }))[0];
}

export async function findStakeVaultPda(programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake_vault")] }))[0];
}

export async function findRewardVaultPda(programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("reward_vault")] }))[0];
}

export async function findClaimPda(user: Address, programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("claim"), enc.encode(user)] }))[0];
}

export async function findStakePda(user: Address, programId: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake"), enc.encode(user)] }))[0];
}

export async function findAta(owner: Address, mint: Address): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
      seeds: [enc.encode(owner), enc.encode(TOKEN_PROGRAM_ID), enc.encode(mint)],
    })
  )[0];
}

export function buildCreateAtaIdempotentIx(payer: Address, owner: Address, mint: Address, ata: Address): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      { address: payer, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]), // CreateIdempotent
  };
}

export interface GlobalConfigData {
  authority: Address;
  poster: Address;
  treasury: Address;
  hloMint: Address;
  stakeVault: Address;
  rewardVault: Address;
  epochLaunchTime: bigint;
  epochSeconds: bigint;
  eMax: bigint;
  pMinMicroUsdc: bigint;
  hasSettled: boolean;
  paused: boolean;
  latestEpoch: bigint;
  latestSlot: bigint;
  latestRoot: Hash32;
  latestTotalEntitled: bigint;
  cumulativeEmissionCap: bigint;
  totalClaimedGross: bigint;
  totalPaid: bigint;
  totalRefined: bigint;
  totalBurned: bigint;
  totalStaked: bigint;
  accPerShare: bigint;
  undrippedRewards: bigint;
  rewardBalance: bigint;
  lastDripTs: bigint;
  /** Backwards-compatible alias for epochLaunchTime. */
  launchTime: bigint;
  /** Backwards-compatible alias for latestEpoch. */
  latestMinute: bigint;
}

export interface UserClaimData {
  user: Address;
  claimed: bigint;
}

export interface UserStakeData {
  user: Address;
  staked: bigint;
  debt: bigint;
  owed: bigint;
}

/** Decodes `programs/hlo::GlobalConfig` (Model A Smooth epoch layout). */
export function decodeGlobalConfig(data: Uint8Array): GlobalConfigData {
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
  const epochLaunchTime = i64();
  const epochSeconds = i64();
  const eMax = u64();
  const pMinMicroUsdc = u64();
  const hasSettled = data[o++] === 1;
  const paused = data[o++] === 1;
  const latestEpoch = u64();
  const latestSlot = u64();
  const latestRoot = bytesToHex32(data.slice(o, o + 32));
  o += 32;
  const latestTotalEntitled = u64();
  const cumulativeEmissionCap = u64();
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
    epochLaunchTime,
    epochSeconds,
    eMax,
    pMinMicroUsdc,
    hasSettled,
    paused,
    latestEpoch,
    latestSlot,
    latestRoot,
    latestTotalEntitled,
    cumulativeEmissionCap,
    totalClaimedGross,
    totalPaid,
    totalRefined,
    totalBurned,
    totalStaked,
    accPerShare,
    undrippedRewards,
    rewardBalance,
    lastDripTs,
    launchTime: epochLaunchTime,
    latestMinute: latestEpoch,
  };
}

export function decodeUserClaim(data: Uint8Array): UserClaimData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    user: dec.decode(data.subarray(8, 40)),
    claimed: v.getBigUint64(40, true),
  };
}

export function decodeUserStake(data: Uint8Array): UserStakeData {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    user: dec.decode(data.subarray(8, 40)),
    staked: v.getBigUint64(40, true),
    debt: v.getBigUint64(48, true),
    owed: v.getBigUint64(56, true),
  };
}

/** SPL Mint layout: supply is u64 LE at byte offset 36. */
export function decodeSplMintSupply(data: Uint8Array): bigint {
  if (data.length < 44) return 0n;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(36, true);
}

/** SPL TokenAccount layout: amount is u64 LE at byte offset 64. */
export function decodeSplTokenAmount(data: Uint8Array): bigint {
  if (data.length < 72) return 0n;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

/** Tail-drip release matching `programs/hlo/src/math.rs::releasable_rewards` 1:1. */
export function releasableRewards(
  totalStaked: bigint,
  undrippedRewards: bigint,
  lastDripTs: bigint,
  nowSec: bigint,
): bigint {
  if (totalStaked <= 0n || undrippedRewards <= 0n || nowSec <= lastDripTs) return 0n;
  const elapsed = nowSec - lastDripTs;
  const dt = elapsed < DRIP_SECONDS ? elapsed : DRIP_SECONDS;
  return (undrippedRewards * dt) / DRIP_SECONDS;
}

/** Computes exact claimable staking rewards at `nowSec`, bounded by released reward vault balance. */
export function previewPendingStakingRewards(
  config: Pick<GlobalConfigData, "totalStaked" | "accPerShare" | "undrippedRewards" | "rewardBalance" | "lastDripTs">,
  userStake: UserStakeData | null,
  nowSec: bigint,
): bigint {
  if (!userStake) return 0n;
  const release = releasableRewards(config.totalStaked, config.undrippedRewards, config.lastDripTs, nowSec);
  const nextAcc =
    config.totalStaked > 0n ? config.accPerShare + (release * ACC_PRECISION) / config.totalStaked : config.accPerShare;
  const whole = userStake.staked * (nextAcc / ACC_PRECISION);
  const frac = (userStake.staked * (nextAcc % ACC_PRECISION)) / ACC_PRECISION;
  const accrued = whole + frac;
  const delta = accrued > userStake.debt ? accrued - userStake.debt : 0n;
  const owed = userStake.owed + delta;
  const remainingUndripped = config.undrippedRewards > release ? config.undrippedRewards - release : 0n;
  const released = config.rewardBalance > remainingUndripped ? config.rewardBalance - remainingUndripped : 0n;
  return owed < released ? owed : released;
}

export interface HloOnChainState {
  initialized: boolean;
  configPda: Address;
  stakeVaultPda: Address;
  rewardVaultPda: Address;
  config: GlobalConfigData | null;
  mintSupply: bigint;
  userClaimed: bigint;
  userStake: UserStakeData | null;
  hloBalance: bigint;
  hloAtaExists: boolean;
  usdcBalance: bigint;
  usdcAtaExists: boolean;
}

/** Reads GlobalConfig, HLO Mint supply, and (if connected) user claim/stake/ATA balances in 1 batched RPC call. */
export async function fetchHloOnChainState(args: {
  rpcUrl: string;
  programId: string;
  hloMint: string;
  usdcMint: string;
  user?: string | null;
}): Promise<HloOnChainState> {
  const rpc = createSolanaRpc(args.rpcUrl);
  const pid = address(args.programId);
  const hloMint = address(args.hloMint);
  const usdcMint = address(args.usdcMint);
  const [configPda, stakeVaultPda, rewardVaultPda] = await Promise.all([
    findConfigPda(pid),
    findStakeVaultPda(pid),
    findRewardVaultPda(pid),
  ]);

  const keys: Address[] = [configPda, hloMint];
  if (args.user) {
    const u = address(args.user);
    const [claimPda, stakePda, hloAta, usdcAta] = await Promise.all([
      findClaimPda(u, pid),
      findStakePda(u, pid),
      findAta(u, hloMint),
      findAta(u, usdcMint),
    ]);
    keys.push(claimPda, stakePda, hloAta, usdcAta);
  }

  const res = await rpc.getMultipleAccounts(keys, { encoding: "base64", commitment: "confirmed" }).send();
  const [configAcc, mintAcc, claimAcc, stakeAcc, hloAtaAcc, usdcAtaAcc] = res.value;

  const config = configAcc ? decodeGlobalConfig(decodeBase64Bytes(configAcc.data[0])) : null;
  const mintSupply = mintAcc ? decodeSplMintSupply(decodeBase64Bytes(mintAcc.data[0])) : 0n;
  const userClaimed = claimAcc ? decodeUserClaim(decodeBase64Bytes(claimAcc.data[0])).claimed : 0n;
  const userStake = stakeAcc ? decodeUserStake(decodeBase64Bytes(stakeAcc.data[0])) : null;
  const hloAtaExists = Boolean(hloAtaAcc);
  const hloBalance = hloAtaAcc ? decodeSplTokenAmount(decodeBase64Bytes(hloAtaAcc.data[0])) : 0n;
  const usdcAtaExists = Boolean(usdcAtaAcc);
  const usdcBalance = usdcAtaAcc ? decodeSplTokenAmount(decodeBase64Bytes(usdcAtaAcc.data[0])) : 0n;

  return {
    initialized: config !== null,
    configPda,
    stakeVaultPda,
    rewardVaultPda,
    config,
    mintSupply,
    userClaimed,
    userStake,
    hloBalance,
    hloAtaExists,
    usdcBalance,
    usdcAtaExists,
  };
}

/**
 * Builds `claim(entitlement, proof)` instructions.
 * Prepends idempotent HLO ATA creation whenever the user's HLO ATA does not exist yet.
 */
export async function buildClaimIxs(args: {
  user: Address;
  entitlement: bigint;
  proof: readonly Hash32[];
  programId: Address;
  hloMint: Address;
  hloAtaExists?: boolean;
}): Promise<Instruction[]> {
  const [config, userClaim, userHloAta] = await Promise.all([
    findConfigPda(args.programId),
    findClaimPda(args.user, args.programId),
    findAta(args.user, args.hloMint),
  ]);

  const proofBytes = args.proof.map((p) => hex32ToBytes(p));
  const data = concatBytes(
    anchorDisc("claim"),
    u64Le(args.entitlement),
    u32Le(proofBytes.length),
    ...proofBytes,
  );

  const ixs: Instruction[] = [];
  if (!args.hloAtaExists) {
    ixs.push(buildCreateAtaIdempotentIx(args.user, args.user, args.hloMint, userHloAta));
  }
  ixs.push({
    programAddress: args.programId,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: args.hloMint, role: AccountRole.WRITABLE },
      { address: userClaim, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data,
  });
  return ixs;
}

export async function buildStakeIxs(args: {
  user: Address;
  amount: bigint;
  programId: Address;
  hloMint: Address;
}): Promise<Instruction[]> {
  if (args.amount <= 0n) throw new Error("Stake amount must be positive.");
  const [config, stakeVault, userStake, userHloAta] = await Promise.all([
    findConfigPda(args.programId),
    findStakeVaultPda(args.programId),
    findStakePda(args.user, args.programId),
    findAta(args.user, args.hloMint),
  ]);
  return [
    {
      programAddress: args.programId,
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
    },
  ];
}

export async function buildUnstakeIxs(args: {
  user: Address;
  amount: bigint;
  programId: Address;
  hloMint: Address;
  hloAtaExists?: boolean;
}): Promise<Instruction[]> {
  if (args.amount <= 0n) throw new Error("Unstake amount must be positive.");
  const [config, stakeVault, userStake, userHloAta] = await Promise.all([
    findConfigPda(args.programId),
    findStakeVaultPda(args.programId),
    findStakePda(args.user, args.programId),
    findAta(args.user, args.hloMint),
  ]);
  const ixs: Instruction[] = [];
  if (!args.hloAtaExists) {
    ixs.push(buildCreateAtaIdempotentIx(args.user, args.user, args.hloMint, userHloAta));
  }
  ixs.push({
    programAddress: args.programId,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: stakeVault, role: AccountRole.WRITABLE },
      { address: userStake, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(anchorDisc("unstake"), u64Le(args.amount)),
  });
  return ixs;
}

export async function buildClaimStakingRewardsIxs(args: {
  user: Address;
  programId: Address;
  hloMint: Address;
  hloAtaExists?: boolean;
}): Promise<Instruction[]> {
  const [config, rewardVault, userStake, userHloAta] = await Promise.all([
    findConfigPda(args.programId),
    findRewardVaultPda(args.programId),
    findStakePda(args.user, args.programId),
    findAta(args.user, args.hloMint),
  ]);
  const ixs: Instruction[] = [];
  if (!args.hloAtaExists) {
    ixs.push(buildCreateAtaIdempotentIx(args.user, args.user, args.hloMint, userHloAta));
  }
  ixs.push({
    programAddress: args.programId,
    accounts: [
      { address: args.user, role: AccountRole.WRITABLE_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
      { address: rewardVault, role: AccountRole.WRITABLE },
      { address: userStake, role: AccountRole.WRITABLE },
      { address: userHloAta, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: anchorDisc("claim_staking_rewards"),
  });
  return ixs;
}

export function solscanUrl(
  cluster: SolanaCluster,
  kind: "tx" | "account" | "token" | "block",
  value: string | bigint | number,
): string {
  const suffix = cluster === "mainnet-beta" ? "" : `?cluster=${cluster === "devnet" ? "devnet" : "custom"}`;
  return `https://solscan.io/${kind}/${value}${suffix}`;
}
