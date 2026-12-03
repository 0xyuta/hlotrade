import { sha256 } from "@noble/hashes/sha2.js";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { withRateLimitRetry } from "./seed.js";

export const DEFAULT_HLO_PROGRAM_ID = address("7bWfaD7FxKHdpoCa3UrQieWufbSnAYo52AZyaoFXU7V6");
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
export const COMPUTE_BUDGET_PROGRAM_ID = address("ComputeBudget111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID = address("BPFLoaderUpgradeab1e11111111111111111111111");
export const USDC_MINT_MAINNET = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export const MAX_EPOCH_EMISSION = 62_500_000_000n;
export const DEFAULT_P_MIN_MICRO_USDC = 50_000n;

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);

export function anchorDisc(name: string): Uint8Array {
  return sha256(utf8(`global:${name}`)).slice(0, 8);
}

export function anchorAccountDisc(name: string): Uint8Array {
  return sha256(utf8(`account:${name}`)).slice(0, 8);
}

export function u64Le(v: bigint): Uint8Array {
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

export function buildSetComputeUnitLimitIx(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2; // SetComputeUnitLimit
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data };
}

export function buildSetComputeUnitPriceIx(microLamports: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3; // SetComputeUnitPrice
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data };
}

export async function findConfigPda(programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("config")] }))[0];
}

export async function findMintPda(programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("hlo_mint")] }))[0];
}

export async function findStakeVaultPda(programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake_vault")] }))[0];
}

export async function findRewardVaultPda(programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("reward_vault")] }))[0];
}

export async function findClaimPda(user: Address, programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("claim"), enc.encode(user)] }))[0];
}

export async function findStakePda(user: Address, programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: programId, seeds: [utf8("stake"), enc.encode(user)] }))[0];
}

export async function findProgramDataPda(programId: Address = DEFAULT_HLO_PROGRAM_ID): Promise<Address> {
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

export function buildSplTransferCheckedIx(args: {
  source: Address;
  mint: Address;
  destination: Address;
  authority: Address;
  amount: bigint;
  decimals: number;
}): Instruction {
  const data = new Uint8Array(10);
  data[0] = 12; // TransferChecked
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
  latestRoot: Uint8Array;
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
}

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
  const latestRoot = data.slice(o, o + 32);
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
  };
}

export function decodeUserClaim(data: Uint8Array): { user: Address; claimed: bigint } {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const user = dec.decode(data.subarray(8, 40));
  const claimed = v.getBigUint64(40, true);
  return { user, claimed };
}

export async function fetchGlobalConfig(
  rpc: ReturnType<typeof createSolanaRpc>,
  programId: Address = DEFAULT_HLO_PROGRAM_ID,
): Promise<GlobalConfigData> {
  const pda = await findConfigPda(programId);
  const info = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
  if (!info.value) throw new Error(`GlobalConfig account ${pda} not initialized`);
  return decodeGlobalConfig(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
}

/** Fetches UserClaim PDAs for all entitled users in batched getMultipleAccounts calls (100/batch). */
export async function fetchClaimedMap(
  rpc: ReturnType<typeof createSolanaRpc>,
  users: readonly Address[],
  programId: Address = DEFAULT_HLO_PROGRAM_ID,
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  if (users.length === 0) return out;
  const pdas = await Promise.all(users.map((u) => findClaimPda(u, programId)));
  for (let i = 0; i < pdas.length; i += 100) {
    const slice = pdas.slice(i, i + 100);
    const res = await rpc.getMultipleAccounts(slice, { encoding: "base64", commitment: "confirmed" }).send();
    for (let j = 0; j < res.value.length; j++) {
      const acc = res.value[j];
      if (!acc) continue;
      const decoded = decodeUserClaim(new Uint8Array(Buffer.from(acc.data[0], "base64")));
      if (decoded.claimed > 0n) out.set(decoded.user, decoded.claimed);
    }
  }
  return out;
}

export async function buildInitializeIx(args: {
  authority: Address;
  poster: Address;
  treasury: Address;
  epochLaunchTime: bigint;
  epochSeconds: bigint;
  eMax?: bigint;
  pMinMicroUsdc?: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_HLO_PROGRAM_ID;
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
    data: concatBytes(
      anchorDisc("initialize"),
      i64Le(args.epochLaunchTime),
      i64Le(args.epochSeconds),
      u64Le(args.eMax ?? MAX_EPOCH_EMISSION),
      u64Le(args.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC),
    ),
  };
}

export async function buildSettleEpochCheckpointIx(args: {
  poster: Address;
  throughEpoch: bigint;
  refSlot: bigint;
  root: Uint8Array;
  totalEntitled: bigint;
  epochFeesMicroUsdc: bigint;
  epochPriceMicroUsdc: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_HLO_PROGRAM_ID;
  const config = await findConfigPda(pid);
  return {
    programAddress: pid,
    accounts: [
      { address: args.poster, role: AccountRole.READONLY_SIGNER },
      { address: config, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(
      anchorDisc("settle_epoch_checkpoint"),
      u64Le(args.throughEpoch),
      u64Le(args.refSlot),
      args.root,
      u64Le(args.totalEntitled),
      u64Le(args.epochFeesMicroUsdc),
      u64Le(args.epochPriceMicroUsdc),
    ),
  };
}

export async function buildClaimIx(args: {
  user: Address;
  entitlement: bigint;
  proof: Uint8Array[];
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_HLO_PROGRAM_ID;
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
    data: concatBytes(anchorDisc("claim"), u64Le(args.entitlement), u32Le(args.proof.length), ...args.proof),
  };
}

export async function buildRecordBuybackIx(args: {
  payer: Address;
  amount: bigint;
  programId?: Address;
}): Promise<Instruction> {
  const pid = args.programId ?? DEFAULT_HLO_PROGRAM_ID;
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

export async function sendAndConfirmIxs(
  rpc: ReturnType<typeof createSolanaRpc>,
  feePayer: KeyPairSigner,
  instructions: readonly Instruction[],
  opts: { computeUnits?: number; priorityMicroLamports?: bigint; version?: "legacy" | 0 } = {},
): Promise<string> {
  const allIxs: Instruction[] = [];
  if (opts.computeUnits) allIxs.push(buildSetComputeUnitLimitIx(opts.computeUnits));
  if (opts.priorityMicroLamports && opts.priorityMicroLamports > 0n) {
    allIxs.push(buildSetComputeUnitPriceIx(opts.priorityMicroLamports));
  }
  allIxs.push(...instructions);

  const { value: latestBlockhash } = await withRateLimitRetry(() =>
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(),
  );
  const msg = pipe(
    createTransactionMessage({ version: opts.version ?? "legacy" }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(allIxs, tx),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const wire = getBase64EncodedWireTransaction(signed);
  const sig = getSignatureFromTransaction(signed);

  await withRateLimitRetry(() =>
    rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send(),
  );
  for (let i = 0; i < 80; i++) {
    const st = await withRateLimitRetry(() =>
      rpc.getSignatureStatuses([sig], { searchTransactionHistory: true }).send(),
    );
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
      if (s.err) {
        const errStr = JSON.stringify(s.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
        throw new Error(`tx ${sig} failed: ${errStr}`);
      }
      return sig;
    }
    if (i > 0 && i % 15 === 0) {
      try {
        await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true }).send();
      } catch {
        // retry broadcast
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`tx confirmation timed out: ${sig}`);
}
