import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { SolanaNotSentError, SolanaRejectedError, SolanaUnconfirmedError, type SolanaSigner } from "./solana";

export const COMPUTE_BUDGET_PROGRAM_ID = address("ComputeBudget111111111111111111111111111111");
export const SOLANA_MAX_TX_BYTES = 1232;
export const FLIGHT_ORDER_CU = 450_000;
export const CLAIM_CU = 250_000;
export const STAKE_CU = 150_000;
export const SWAP_CU = 250_000;
export const DEFAULT_PRIORITY_MICROLAMPORTS = 10_000n;

export function buildComputeBudgetIxs(computeUnits?: number, priorityMicroLamports = DEFAULT_PRIORITY_MICROLAMPORTS): Instruction[] {
  const out: Instruction[] = [];
  if (computeUnits && computeUnits > 0) {
    const data = new Uint8Array(5);
    data[0] = 2; // SetComputeUnitLimit
    new DataView(data.buffer).setUint32(1, computeUnits, true);
    out.push({ programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data });
  }
  if (priorityMicroLamports > 0n) {
    const data = new Uint8Array(9);
    data[0] = 3; // SetComputeUnitPrice
    new DataView(data.buffer).setBigUint64(1, priorityMicroLamports, true);
    out.push({ programAddress: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data });
  }
  return out;
}

const b64Dec = getBase64Decoder();
const b64Enc = getBase64Encoder();
const b58 = getBase58Decoder();
const txEnc = getTransactionEncoder();

export function assertTxSizeWithinLimit(bytes: Uint8Array, label = "Transaction"): void {
  if (bytes.length > SOLANA_MAX_TX_BYTES) {
    throw new Error(`${label} is ${bytes.length} bytes, exceeding Solana's ${SOLANA_MAX_TX_BYTES}-byte limit.`);
  }
}

export async function confirmSignature(
  rpc: ReturnType<typeof createSolanaRpc>,
  sig: string,
  wireB64?: string,
): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const st = await rpc.getSignatureStatuses([sig as never], { searchTransactionHistory: true }).send();
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
      if (s.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(s.err)}`);
      return sig;
    }
    if (wireB64 && i > 0 && i % 10 === 0) {
      try {
        await rpc.sendTransaction(wireB64 as never, { encoding: "base64", skipPreflight: true }).send();
      } catch {
        // retry broadcast
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Transaction ${sig.slice(0, 12)}… was sent but confirmation timed out. Check Solscan.`);
}

/**
 * Compiles a version-0 Solana transaction with a fresh confirmed blockhash, optional compute
 * unit limit + priority fee, enforces Solana's 1232-byte wire limit, signs via Wallet Standard
 * (Solflare/Phantom/Backpack), broadcasts, and waits for confirmation.
 */
export async function sendSolanaInstructions(args: {
  rpcUrl: string;
  signer: SolanaSigner;
  instructions: readonly Instruction[];
  computeUnits?: number;
  priorityMicroLamports?: bigint;
}): Promise<string> {
  const rpc = createSolanaRpc(args.rpcUrl);
  const payer = address(args.signer.address);
  const ixs = [...buildComputeBudgetIxs(args.computeUnits, args.priorityMicroLamports), ...args.instructions];

  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(ixs, tx),
  );
  const compiled = compileTransaction(message);
  const unsignedBytes = new Uint8Array(txEnc.encode(compiled));
  assertTxSizeWithinLimit(unsignedBytes);

  if (args.signer.kind === "sign") {
    const signedBytes = await args.signer.sign(unsignedBytes);
    const wireB64 = b64Dec.decode(signedBytes);
    const sig = await rpc
      .sendTransaction(wireB64 as never, { encoding: "base64", preflightCommitment: "confirmed" })
      .send();
    return confirmSignature(rpc, String(sig), wireB64);
  }

  const sigBytes = await args.signer.signAndSend(unsignedBytes);
  const sig = b58.decode(sigBytes);
  return confirmSignature(rpc, sig);
}

/**
 * Signs and sends a pre-built serialized base64 v0 transaction (e.g. Jupiter Swap V1 response),
 * enforcing Solana's 1232-byte limit before handing off to Wallet Standard.
 */
export async function sendSerializedBase64Tx(args: {
  rpcUrl: string;
  signer: SolanaSigner;
  txBase64: string;
}): Promise<string> {
  const rpc = createSolanaRpc(args.rpcUrl);
  const unsignedBytes = new Uint8Array(b64Enc.encode(args.txBase64));
  assertTxSizeWithinLimit(unsignedBytes, "Swap transaction");

  if (args.signer.kind === "sign") {
    const signedBytes = await args.signer.sign(unsignedBytes);
    const wireB64 = b64Dec.decode(signedBytes);
    const sig = await rpc
      .sendTransaction(wireB64 as never, { encoding: "base64", preflightCommitment: "confirmed" })
      .send();
    return confirmSignature(rpc, String(sig), wireB64);
  }

  const sigBytes = await args.signer.signAndSend(unsignedBytes);
  const sig = b58.decode(sigBytes);
  return confirmSignature(rpc, sig);
}

/**
 * Signs a compiled unsigned v0 transaction with the connected Wallet Standard wallet and returns
 * the base64 wire transaction (used for Phoenix `/v1/exchange/send-register-ixs`).
 */
export async function signSolanaV0Base64(args: {
  rpcUrl: string;
  signer: SolanaSigner;
  instructions: readonly Instruction[];
}): Promise<string> {
  if (args.signer.kind !== "sign") {
    throw new SolanaNotSentError("Your wallet must support signing transactions (signTransaction) to register.");
  }
  const rpc = createSolanaRpc(args.rpcUrl);
  const payer = address(args.signer.address);
  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: "finalized" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(args.instructions, tx),
  );
  const compiled = compileTransaction(message);
  const unsignedBytes = new Uint8Array(txEnc.encode(compiled));
  assertTxSizeWithinLimit(unsignedBytes, "Registration transaction");
  const signedBytes = await args.signer.sign(unsignedBytes);
  return b64Dec.decode(signedBytes);
}

/** Extracts a concise, user-readable message from Wallet Standard, RPC, or Phoenix errors. */
export function friendlySolanaError(e: unknown): string {
  if (e instanceof SolanaRejectedError) return e.message;
  if (e instanceof SolanaNotSentError || e instanceof SolanaUnconfirmedError) return e.message;
  const raw = e instanceof Error ? e.message : String(e);
  if (/insufficient lamports|insufficient funds for rent/i.test(raw)) {
    return "Not enough SOL in your wallet for transaction fees or account rent.";
  }
  if (/blockhash not found/i.test(raw)) {
    return "The transaction expired before landing. Please try again.";
  }
  if (/0x1\b|insufficient funds/i.test(raw)) {
    return "Insufficient token balance for this transaction.";
  }
  if (/slippage|exceeded|0x1771|6001/i.test(raw)) {
    return "Price moved beyond your slippage limit. Try again or adjust slippage.";
  }
  return raw.length > 220 ? `${raw.slice(0, 220)}…` : raw;
}

export { getBase64EncodedWireTransaction };
