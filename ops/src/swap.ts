import { sha256 } from "@noble/hashes/sha2.js";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { concatBytes, TOKEN_PROGRAM_ID, u64Le } from "./hlo-program.js";

export const RAYDIUM_CPMM_PROGRAM_ID = address("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
export const RAYDIUM_SWAP_BASE_INPUT_DISC = sha256(new TextEncoder().encode("global:swap_base_input")).slice(0, 8);
const FEE_DENOM = 1_000_000n;
const HLO_SCALE = 1_000_000_000n; // 10^9 HLO atomic units

export interface RaydiumPoolConfig {
  /** Defaults to mainnet Raydium CPMM; set to CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW on Devnet. */
  programId?: Address;
  poolState: Address;
  ammConfig: Address;
  token0Vault: Address;
  token1Vault: Address;
  token0Mint: Address;
  token1Mint: Address;
  observationState: Address;
  /** Pool trade fee rate in parts per 1,000,000 (standard Raydium CPMM = 2500 = 0.25%). */
  tradeFeeRate: bigint;
}

export interface SwapQuoteResult {
  venue: "jupiter" | "raydium-cpmm";
  inputMint: Address;
  outputMint: Address;
  amountIn: bigint;
  expectedOut: bigint;
  minOut: bigint;
  slippageBps: number;
  /** Raw Jupiter quote JSON when venue === "jupiter". */
  jupiterQuote?: unknown;
}

/**
 * Dynamically maps a Raydium CPMM pool's `(token0, token1)` to `(usdcVault, hloVault)`
 * by comparing mint pubkeys — NEVER hardcoding `token0 = HLO`.
 */
export function resolvePoolVaults(
  pool: RaydiumPoolConfig,
  usdcMint: Address,
  hloMint: Address,
): { usdcVault: Address; hloVault: Address; hloIsToken0: boolean } {
  if (pool.token0Mint === hloMint && pool.token1Mint === usdcMint) {
    return { usdcVault: pool.token1Vault, hloVault: pool.token0Vault, hloIsToken0: true };
  }
  if (pool.token0Mint === usdcMint && pool.token1Mint === hloMint) {
    return { usdcVault: pool.token0Vault, hloVault: pool.token1Vault, hloIsToken0: false };
  }
  throw new Error(
    `Raydium pool mints (${pool.token0Mint}, ${pool.token1Mint}) do not match (USDC=${usdcMint}, HLO=${hloMint})`,
  );
}

/**
 * Resolves `(inputVault, outputVault, outputMint)` dynamically for any swap direction on the pool,
 * strictly validating BOTH `inputMint` and `outputMint`.
 */
export function resolveSwapVaults(
  pool: RaydiumPoolConfig,
  inputMint: Address,
  outputMint: Address,
): { inputVault: Address; outputVault: Address; zeroForOne: boolean } {
  if (inputMint === pool.token0Mint && outputMint === pool.token1Mint) {
    return { inputVault: pool.token0Vault, outputVault: pool.token1Vault, zeroForOne: true };
  }
  if (inputMint === pool.token1Mint && outputMint === pool.token0Mint) {
    return { inputVault: pool.token1Vault, outputVault: pool.token0Vault, zeroForOne: false };
  }
  throw new Error(
    `Swap pair (${inputMint} -> ${outputMint}) does not match Raydium pool (${pool.token0Mint}, ${pool.token1Mint})`,
  );
}

/**
 * Computes exact spot price of 1.0 HLO in micro-USDC (6 decimals) from pool vault reserves:
 *   price_micro_usdc = floor(usdcReserve * 10^9 / hloReserve)
 * Example: 500 USDC (500_000_000) / 10,000 HLO (10_000_000_000_000) = 50_000 ($0.05).
 */
export function computeHloSpotPriceMicroUsdc(args: {
  usdcReserve: bigint;
  hloReserve: bigint;
}): bigint {
  if (args.usdcReserve <= 0n || args.hloReserve <= 0n) {
    throw new Error(`empty Raydium pool reserves (usdc=${args.usdcReserve}, hlo=${args.hloReserve})`);
  }
  const price = (args.usdcReserve * HLO_SCALE) / args.hloReserve;
  if (price <= 0n) throw new Error("computed HLO spot price rounded to zero");
  return price;
}

/** Reads live Raydium CPMM vault reserves dynamically by mint and returns exact HLO price in micro-USDC. */
export async function fetchRaydiumHloPriceMicroUsdc(args: {
  rpc: ReturnType<typeof createSolanaRpc>;
  pool: RaydiumPoolConfig;
  usdcMint: Address;
  hloMint: Address;
}): Promise<{
  priceMicroUsdc: bigint;
  usdcReserve: bigint;
  hloReserve: bigint;
  hloIsToken0: boolean;
}> {
  const { usdcVault, hloVault, hloIsToken0 } = resolvePoolVaults(args.pool, args.usdcMint, args.hloMint);
  const [usdcRes, hloRes] = await Promise.all([
    args.rpc.getTokenAccountBalance(usdcVault, { commitment: "confirmed" }).send(),
    args.rpc.getTokenAccountBalance(hloVault, { commitment: "confirmed" }).send(),
  ]);
  const usdcReserve = BigInt(usdcRes.value.amount);
  const hloReserve = BigInt(hloRes.value.amount);
  const priceMicroUsdc = computeHloSpotPriceMicroUsdc({ usdcReserve, hloReserve });
  return { priceMicroUsdc, usdcReserve, hloReserve, hloIsToken0 };
}

export function applySlippageMinOut(expectedOut: bigint, slippageBps: number): bigint {
  if (slippageBps < 1 || slippageBps > 5_000) throw new Error(`invalid slippageBps ${slippageBps}`);
  if (expectedOut <= 0n) throw new Error("expectedOut must be positive");
  const minOut = (expectedOut * BigInt(10_000 - slippageBps)) / 10_000n;
  if (minOut <= 0n) throw new Error("minOut rounded to zero");
  return minOut;
}

/**
 * Constant-product Raydium CPMM quote (matching `CurveCalculator::swap_base_input_without_fees`).
 */
export function quoteRaydiumCpmmMath(args: {
  amountIn: bigint;
  inputReserve: bigint;
  outputReserve: bigint;
  tradeFeeRate: bigint;
  slippageBps: number;
}): { expectedOut: bigint; minOut: bigint } {
  if (args.amountIn <= 0n) throw new Error("amountIn must be positive");
  if (args.inputReserve <= 0n || args.outputReserve <= 0n) throw new Error("empty pool reserves");
  // Ceiling fee deduction matching Raydium cp-swap Fees::trading_fee
  const tradeFee = (args.amountIn * args.tradeFeeRate + FEE_DENOM - 1n) / FEE_DENOM;
  const effectiveIn = args.amountIn - tradeFee;
  if (effectiveIn <= 0n) throw new Error("amountIn too small after fee");
  const expectedOut = (effectiveIn * args.outputReserve) / (args.inputReserve + effectiveIn);
  if (expectedOut <= 0n) throw new Error("output amount is zero");
  return {
    expectedOut,
    minOut: applySlippageMinOut(expectedOut, args.slippageBps),
  };
}

export async function findRaydiumCpmmAuthority(programId: Address = RAYDIUM_CPMM_PROGRAM_ID): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: programId,
      seeds: [new TextEncoder().encode("vault_and_lp_mint_auth_seed")],
    })
  )[0];
}

/**
 * Builds the 13-account Raydium CPMM `swap_base_input` instruction directly in `@solana/kit`
 * resolving input/output vaults dynamically by mint and strictly enforcing `minimumAmountOut`.
 */
export async function buildRaydiumCpmmSwapIx(args: {
  payer: Address;
  pool: RaydiumPoolConfig;
  inputMint: Address;
  outputMint?: Address;
  userInputAta: Address;
  userOutputAta: Address;
  amountIn: bigint;
  minOut: bigint;
  programId?: Address;
}): Promise<Instruction> {
  if (args.amountIn <= 0n || args.minOut <= 0n) {
    throw new Error("Raydium swap requires positive amountIn and minOut");
  }
  const outputMint =
    args.outputMint ??
    (args.inputMint === args.pool.token0Mint
      ? args.pool.token1Mint
      : args.inputMint === args.pool.token1Mint
        ? args.pool.token0Mint
        : (() => {
            throw new Error(`inputMint ${args.inputMint} does not match Raydium pool mints`);
          })());
  const { inputVault, outputVault } = resolveSwapVaults(args.pool, args.inputMint, outputMint);
  const programId = args.programId ?? args.pool.programId ?? RAYDIUM_CPMM_PROGRAM_ID;
  const authority = await findRaydiumCpmmAuthority(programId);

  return {
    programAddress: programId,
    accounts: [
      { address: args.payer, role: AccountRole.READONLY_SIGNER },
      { address: authority, role: AccountRole.READONLY },
      { address: args.pool.ammConfig, role: AccountRole.READONLY },
      { address: args.pool.poolState, role: AccountRole.WRITABLE },
      { address: args.userInputAta, role: AccountRole.WRITABLE },
      { address: args.userOutputAta, role: AccountRole.WRITABLE },
      { address: inputVault, role: AccountRole.WRITABLE },
      { address: outputVault, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: args.inputMint, role: AccountRole.READONLY },
      { address: outputMint, role: AccountRole.READONLY },
      { address: args.pool.observationState, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(RAYDIUM_SWAP_BASE_INPUT_DISC, u64Le(args.amountIn), u64Le(args.minOut)),
  };
}

/**
 * Fetches a Jupiter Swap V1 quote (`api.jup.ag/swap/v1/quote`) with optional free `x-api-key`,
 * strictly enforcing `slippageBps` and verifying `otherAmountThreshold` (`minOut`).
 */
export async function quoteJupiter(args: {
  apiUrl: string;
  apiKey?: string;
  inputMint: Address;
  outputMint: Address;
  amountIn: bigint;
  slippageBps: number;
  fetchFn?: typeof fetch;
}): Promise<SwapQuoteResult> {
  const fetchFn = args.fetchFn ?? fetch;
  const q = new URLSearchParams({
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amount: args.amountIn.toString(),
    slippageBps: String(args.slippageBps),
    restrictIntermediateTokens: "true",
  });
  const headers: Record<string, string> = { accept: "application/json" };
  if (args.apiKey) headers["x-api-key"] = args.apiKey;

  const res = await fetchFn(`${args.apiUrl.replace(/\/$/, "")}/quote?${q}`, {
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`Jupiter quote failed: HTTP ${res.status}`);
  const body = (await res.json()) as {
    outAmount?: string;
    otherAmountThreshold?: string;
    error?: string;
  };
  if (body.error || !body.outAmount || !body.otherAmountThreshold) {
    throw new Error(`Jupiter quote invalid: ${body.error ?? "missing outAmount"}`);
  }
  const expectedOut = BigInt(body.outAmount);
  const jupMinOut = BigInt(body.otherAmountThreshold);
  const strictMinOut = applySlippageMinOut(expectedOut, args.slippageBps);
  const minOut = jupMinOut >= strictMinOut ? jupMinOut : strictMinOut;
  if (jupMinOut < strictMinOut) {
    throw new Error(`Jupiter otherAmountThreshold ${jupMinOut} violates slippage floor ${strictMinOut}`);
  }
  return {
    venue: "jupiter",
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amountIn: args.amountIn,
    expectedOut,
    minOut,
    slippageBps: args.slippageBps,
    jupiterQuote: body,
  };
}

/** Requests a base64-encoded versioned swap transaction from Jupiter Swap V1. */
export async function buildJupiterSwapTx(args: {
  apiUrl: string;
  apiKey?: string;
  userPublicKey: Address;
  quoteResponse: unknown;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const fetchFn = args.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (args.apiKey) headers["x-api-key"] = args.apiKey;

  const res = await fetchFn(`${args.apiUrl.replace(/\/$/, "")}/swap`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      quoteResponse: args.quoteResponse,
      userPublicKey: args.userPublicKey,
      wrapAndUnwrapSol: false,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: "auto",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Jupiter swap build failed: HTTP ${res.status}`);
  const body = (await res.json()) as { swapTransaction?: string; error?: string };
  if (!body.swapTransaction) throw new Error(`Jupiter swap invalid: ${body.error ?? "missing swapTransaction"}`);
  return body.swapTransaction;
}

/**
 * Quotes USDC -> HLO via Jupiter (`api.jup.ag`) first, automatically falling back to direct
 * dynamic-vault Raydium CPMM constant-product reserves when Jupiter does not route a small pool.
 */
export async function quoteBuybackWithFallback(args: {
  jupiterApiUrl?: string;
  jupiterApiKey?: string;
  raydiumPool?: RaydiumPoolConfig;
  getTokenBalance: (vault: Address) => Promise<bigint>;
  inputMint: Address;
  outputMint: Address;
  amountIn: bigint;
  slippageBps: number;
  fetchFn?: typeof fetch;
}): Promise<SwapQuoteResult> {
  let jupErr: unknown = null;
  if (args.jupiterApiUrl) {
    try {
      return await quoteJupiter({
        apiUrl: args.jupiterApiUrl,
        apiKey: args.jupiterApiKey,
        inputMint: args.inputMint,
        outputMint: args.outputMint,
        amountIn: args.amountIn,
        slippageBps: args.slippageBps,
        fetchFn: args.fetchFn,
      });
    } catch (e) {
      jupErr = e;
    }
  }

  if (!args.raydiumPool) {
    throw new Error(`Jupiter quote failed and no Raydium CPMM fallback configured: ${String(jupErr)}`);
  }

  const { inputVault, outputVault } = resolveSwapVaults(args.raydiumPool, args.inputMint, args.outputMint);
  const [inputReserve, outputReserve] = await Promise.all([
    args.getTokenBalance(inputVault),
    args.getTokenBalance(outputVault),
  ]);
  const { expectedOut, minOut } = quoteRaydiumCpmmMath({
    amountIn: args.amountIn,
    inputReserve,
    outputReserve,
    tradeFeeRate: args.raydiumPool.tradeFeeRate,
    slippageBps: args.slippageBps,
  });

  return {
    venue: "raydium-cpmm",
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amountIn: args.amountIn,
    expectedOut,
    minOut,
    slippageBps: args.slippageBps,
  };
}
