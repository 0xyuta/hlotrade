import { sha256 } from "@noble/hashes/sha2.js";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import type { AppConfig, RaydiumPoolAppConfig } from "../config/validate";
import {
  buildCreateAtaIdempotentIx,
  concatBytes,
  decodeBase64Bytes,
  decodeSplTokenAmount,
  findAta,
  TOKEN_PROGRAM_ID,
  u64Le,
} from "../solana/hloProgram";
import type { SolanaSigner } from "../wallet/solana";
import { sendSerializedBase64Tx, sendSolanaInstructions, SWAP_CU } from "../wallet/tx";

export const RAYDIUM_CPMM_PROGRAM_ID = address("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
export const RAYDIUM_SWAP_BASE_INPUT_DISC = sha256(new TextEncoder().encode("global:swap_base_input")).slice(0, 8);
const FEE_DENOM = 1_000_000n;
const HLO_SCALE = 1_000_000_000n;

export type SwapSide = "buy" | "sell";

export interface BrowserSwapQuote {
  venue: "jupiter" | "raydium-cpmm";
  side: SwapSide;
  inputMint: Address;
  outputMint: Address;
  inputDecimals: number;
  outputDecimals: number;
  amountIn: bigint;
  expectedOut: bigint;
  minOut: bigint;
  slippageBps: number;
  priceImpactPct: number | null;
  jupiterQuote?: unknown;
}

export type QuoteOutcome =
  | { kind: "quote"; quote: BrowserSwapQuote }
  | { kind: "unavailable"; reason: string };

/**
 * Dynamically maps `(inputMint, outputMint)` to the exact `(inputVault, outputVault)` on a
 * Raydium CPMM pool — NEVER assuming `token0 = HLO`.
 */
export function resolveRaydiumSwapVaults(
  pool: RaydiumPoolAppConfig,
  inputMint: Address,
  outputMint: Address,
): { inputVault: Address; outputVault: Address; zeroForOne: boolean } {
  const m0 = address(pool.token0Mint);
  const m1 = address(pool.token1Mint);
  if (inputMint === m0 && outputMint === m1) {
    return { inputVault: address(pool.token0Vault), outputVault: address(pool.token1Vault), zeroForOne: true };
  }
  if (inputMint === m1 && outputMint === m0) {
    return { inputVault: address(pool.token1Vault), outputVault: address(pool.token0Vault), zeroForOne: false };
  }
  throw new Error("Configured Raydium CPMM pool mints do not match this swap pair.");
}

/** Computes spot price of 1 HLO in micro-USDC from `(usdcReserve, hloReserve)` (6 dec / 9 dec). */
export function computeHloSpotPriceMicroUsdc(usdcReserve: bigint, hloReserve: bigint): bigint {
  if (usdcReserve <= 0n || hloReserve <= 0n) throw new Error("Pool has no liquidity yet.");
  return (usdcReserve * HLO_SCALE) / hloReserve;
}

export function parseTokenAmount(raw: string, decimals: number): bigint | null {
  const s = raw.trim();
  if (!s) return null;
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const fracRaw = m[2] ?? "";
  if (fracRaw.length > decimals) return null;
  const whole = BigInt(m[1]);
  const frac = BigInt(fracRaw.padEnd(decimals, "0") || "0");
  const out = whole * 10n ** BigInt(decimals) + frac;
  return out > 0n ? out : null;
}

export function parseSlippageBps(pctText: string): number | null {
  const n = Number(pctText.trim());
  if (!Number.isFinite(n) || n <= 0 || n > 50) return null;
  const bps = Math.round(n * 100);
  return bps >= 1 && bps <= 5_000 ? bps : null;
}

export function applySlippageMinOut(expectedOut: bigint, slippageBps: number): bigint {
  if (slippageBps < 1 || slippageBps > 5_000) throw new Error(`Invalid slippage ${slippageBps} bps.`);
  if (expectedOut <= 0n) throw new Error("Quoted output is zero.");
  const minOut = (expectedOut * BigInt(10_000 - slippageBps)) / 10_000n;
  if (minOut <= 0n) throw new Error("Amount too small for slippage protection.");
  return minOut;
}

/** Constant-product Raydium CPMM quote matching `ops/src/swap.ts` and Raydium cp-swap 1:1. */
export function quoteRaydiumCpmmMath(args: {
  amountIn: bigint;
  inputReserve: bigint;
  outputReserve: bigint;
  tradeFeeRate: bigint;
  slippageBps: number;
}): { expectedOut: bigint; minOut: bigint; priceImpactPct: number } {
  if (args.amountIn <= 0n) throw new Error("Amount must be positive.");
  if (args.inputReserve <= 0n || args.outputReserve <= 0n) throw new Error("Pool has no liquidity yet.");
  const tradeFee = (args.amountIn * args.tradeFeeRate + FEE_DENOM - 1n) / FEE_DENOM;
  const effectiveIn = args.amountIn - tradeFee;
  if (effectiveIn <= 0n) throw new Error("Amount is too small after pool fee.");
  const expectedOut = (effectiveIn * args.outputReserve) / (args.inputReserve + effectiveIn);
  if (expectedOut <= 0n) throw new Error("Output amount is zero.");
  const idealOut = (effectiveIn * args.outputReserve) / args.inputReserve;
  const impact = idealOut > 0n ? Number(((idealOut - expectedOut) * 10_000n) / idealOut) / 100 : 0;
  return {
    expectedOut,
    minOut: applySlippageMinOut(expectedOut, args.slippageBps),
    priceImpactPct: Math.max(0, impact),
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

/** Builds the 13-account Raydium CPMM `swap_base_input` instruction resolving vaults dynamically by mint. */
export async function buildRaydiumCpmmSwapIx(args: {
  payer: Address;
  pool: RaydiumPoolAppConfig;
  inputMint: Address;
  outputMint?: Address;
  userInputAta: Address;
  userOutputAta: Address;
  amountIn: bigint;
  minOut: bigint;
  programId?: Address;
}): Promise<Instruction> {
  if (args.amountIn <= 0n || args.minOut <= 0n) {
    throw new Error("Raydium swap requires positive input and minimum output.");
  }
  const outputMint =
    args.outputMint ??
    (args.inputMint === address(args.pool.token0Mint)
      ? address(args.pool.token1Mint)
      : args.inputMint === address(args.pool.token1Mint)
        ? address(args.pool.token0Mint)
        : (() => {
            throw new Error("Input mint does not match configured Raydium CPMM pool.");
          })());
  const { inputVault, outputVault } = resolveRaydiumSwapVaults(args.pool, args.inputMint, outputMint);
  const programId = args.programId ?? (args.pool.programId ? address(args.pool.programId) : RAYDIUM_CPMM_PROGRAM_ID);
  const authority = await findRaydiumCpmmAuthority(programId);

  return {
    programAddress: programId,
    accounts: [
      { address: args.payer, role: AccountRole.READONLY_SIGNER },
      { address: authority, role: AccountRole.READONLY },
      { address: address(args.pool.ammConfig), role: AccountRole.READONLY },
      { address: address(args.pool.poolState), role: AccountRole.WRITABLE },
      { address: args.userInputAta, role: AccountRole.WRITABLE },
      { address: args.userOutputAta, role: AccountRole.WRITABLE },
      { address: inputVault, role: AccountRole.WRITABLE },
      { address: outputVault, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
      { address: args.inputMint, role: AccountRole.READONLY },
      { address: outputMint, role: AccountRole.READONLY },
      { address: address(args.pool.observationState), role: AccountRole.WRITABLE },
    ],
    data: concatBytes(RAYDIUM_SWAP_BASE_INPUT_DISC, u64Le(args.amountIn), u64Le(args.minOut)),
  };
}

/**
 * Quotes USDC <-> HLO via our Cloudflare Worker Jupiter proxy (`/api/jup/quote`) on Mainnet,
 * falling back cleanly to dynamic-vault direct Raydium CPMM pool reserves.
 */
export async function quoteSwap(args: {
  config: AppConfig;
  side: SwapSide;
  amountIn: bigint;
  slippageBps: number;
  fetchFn?: typeof fetch;
  readReserves?: (
    pool: RaydiumPoolAppConfig,
    inputMint: Address,
    outputMint: Address,
  ) => Promise<{ inputReserve: bigint; outputReserve: bigint }>;
}): Promise<QuoteOutcome> {
  const { config, side, amountIn, slippageBps } = args;
  const fetchFn = args.fetchFn ?? fetch;
  const inputMint = address(side === "buy" ? config.usdcMint : config.hloMint);
  const outputMint = address(side === "buy" ? config.hloMint : config.usdcMint);
  const inputDecimals = side === "buy" ? 6 : 9;
  const outputDecimals = side === "buy" ? 9 : 6;

  if (config.cluster === "mainnet-beta") {
    try {
      const q = new URLSearchParams({
        inputMint,
        outputMint,
        amount: amountIn.toString(),
        slippageBps: String(slippageBps),
        restrictIntermediateTokens: "true",
      });
      const base = config.jupiterApi.replace(/\/$/, "");
      const res = await fetchFn(`${base}/quote?${q}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          outAmount?: string;
          otherAmountThreshold?: string;
          priceImpactPct?: string;
          error?: string;
        };
        if (!body.error && body.outAmount && body.otherAmountThreshold) {
          const expectedOut = BigInt(body.outAmount);
          const jupMinOut = BigInt(body.otherAmountThreshold);
          const strictMinOut = applySlippageMinOut(expectedOut, slippageBps);
          if (jupMinOut >= strictMinOut) {
            const parsedImpact = body.priceImpactPct !== undefined ? Number(body.priceImpactPct) * 100 : null;
            return {
              kind: "quote",
              quote: {
                venue: "jupiter",
                side,
                inputMint,
                outputMint,
                inputDecimals,
                outputDecimals,
                amountIn,
                expectedOut,
                minOut: jupMinOut,
                slippageBps,
                priceImpactPct: Number.isFinite(parsedImpact) ? parsedImpact : null,
                jupiterQuote: body,
              },
            };
          }
        }
      }
    } catch {
      // Fall through cleanly to direct Raydium CPMM routing.
    }
  }

  if (!config.raydiumPool) {
    return {
      kind: "unavailable",
      reason: "The HLO / USDC liquidity pool is not live yet. You can still mine HLO rewards through predictions.",
    };
  }

  try {
    const { inputReserve, outputReserve } = args.readReserves
      ? await args.readReserves(config.raydiumPool, inputMint, outputMint)
      : await readRaydiumPoolReserves(config.solanaRpc, config.raydiumPool, inputMint, outputMint);

    const { expectedOut, minOut, priceImpactPct } = quoteRaydiumCpmmMath({
      amountIn,
      inputReserve,
      outputReserve,
      tradeFeeRate: BigInt(config.raydiumPool.tradeFeeRate),
      slippageBps,
    });
    return {
      kind: "quote",
      quote: {
        venue: "raydium-cpmm",
        side,
        inputMint,
        outputMint,
        inputDecimals,
        outputDecimals,
        amountIn,
        expectedOut,
        minOut,
        slippageBps,
        priceImpactPct,
      },
    };
  } catch (e) {
    return {
      kind: "unavailable",
      reason: e instanceof Error ? e.message : "Could not quote the HLO / USDC pool right now.",
    };
  }
}

export async function readRaydiumPoolReserves(
  rpcUrl: string,
  pool: RaydiumPoolAppConfig,
  inputMint: Address,
  outputMint: Address,
): Promise<{ inputReserve: bigint; outputReserve: bigint }> {
  const rpc = createSolanaRpc(rpcUrl);
  const { inputVault, outputVault } = resolveRaydiumSwapVaults(pool, inputMint, outputMint);
  const res = await rpc.getMultipleAccounts([inputVault, outputVault], { encoding: "base64", commitment: "confirmed" }).send();
  const [inAcc, outAcc] = res.value;
  if (!inAcc || !outAcc) throw new Error("Raydium pool vaults not found on-chain.");
  return {
    inputReserve: decodeSplTokenAmount(decodeBase64Bytes(inAcc.data[0])),
    outputReserve: decodeSplTokenAmount(decodeBase64Bytes(outAcc.data[0])),
  };
}

/**
 * Executes a quoted swap via Jupiter Worker proxy or direct dynamic-vault Raydium CPMM `swap_base_input`.
 * Prepends idempotent output ATA creation when absent.
 */
export async function executeSwap(args: {
  config: AppConfig;
  signer: SolanaSigner;
  quote: BrowserSwapQuote;
  outputAtaExists?: boolean;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const { config, signer, quote } = args;
  const fetchFn = args.fetchFn ?? fetch;

  if (quote.venue === "jupiter") {
    const base = config.jupiterApi.replace(/\/$/, "");
    const res = await fetchFn(`${base}/swap`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        quoteResponse: quote.jupiterQuote,
        userPublicKey: signer.address,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Jupiter swap build failed (${res.status})${errBody ? `: ${errBody.slice(0, 120)}` : ""}`);
    }
    const body = (await res.json()) as { swapTransaction?: string; error?: string };
    if (!body.swapTransaction) {
      throw new Error(body.error ?? "Jupiter did not return a transaction.");
    }
    return sendSerializedBase64Tx({
      rpcUrl: config.solanaRpc,
      signer,
      txBase64: body.swapTransaction,
    });
  }

  if (!config.raydiumPool) {
    throw new Error("Raydium CPMM pool is not configured.");
  }

  const payer = address(signer.address);
  const [userInputAta, userOutputAta] = await Promise.all([
    findAta(payer, quote.inputMint),
    findAta(payer, quote.outputMint),
  ]);
  const ixs: Instruction[] = [];
  if (!args.outputAtaExists) {
    ixs.push(buildCreateAtaIdempotentIx(payer, payer, quote.outputMint, userOutputAta));
  }
  ixs.push(
    await buildRaydiumCpmmSwapIx({
      payer,
      pool: config.raydiumPool,
      inputMint: quote.inputMint,
      outputMint: quote.outputMint,
      userInputAta,
      userOutputAta,
      amountIn: quote.amountIn,
      minOut: quote.minOut,
    }),
  );
  return sendSolanaInstructions({
    rpcUrl: config.solanaRpc,
    signer,
    instructions: ixs,
    computeUnits: SWAP_CU,
  });
}
