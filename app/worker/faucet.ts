import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import type { Env } from "./env.js";

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
const DEFAULT_DEVNET_RPC = "https://solana-devnet.api.onfinality.io/public";
const FAUCET_AMOUNT_USD = 1_000;
const FAUCET_AMOUNT_ATOMIC = 1_000_000_000n; // 1,000 * 10^6

const enc = getAddressEncoder();

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function findAta(owner: Address, mint: Address): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
      seeds: [enc.encode(owner), enc.encode(TOKEN_PROGRAM_ID), enc.encode(mint)],
    })
  )[0];
}

function createAtaIdempotentIx(payer: Address, owner: Address, mint: Address, ata: Address): Instruction {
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
    data: new Uint8Array([1]),
  };
}

function mintToIx(mint: Address, destination: Address, authority: Address, amount: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 7; // SPL Token MintTo
  new DataView(data.buffer).setBigUint64(1, amount, true);
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [
      { address: mint, role: AccountRole.WRITABLE },
      { address: destination, role: AccountRole.WRITABLE },
      { address: authority, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

/**
 * Devnet-only 1-click test-USDC faucet (`POST /api/faucet`).
 * Signs a `[CreateIdempotent(userUsdcAta), MintTo(1,000 test-USDC)]` transaction using the
 * server-side `DEVNET_FAUCET_KEY` Worker secret. When the caller supplies a fresh Devnet
 * `blockhash`, the Worker performs zero outbound RPC calls (immune to shared-IP 403/429) and
 * returns the fully signed base64 transaction for immediate broadcast by the client.
 */
export async function handleDevnetFaucet(
  request: Request,
  env: Pick<Env, "HLO_NETWORK" | "DEVNET_FAUCET_KEY" | "DEVNET_USDC_MINT" | "DEVNET_RPC_URL">,
): Promise<Response> {
  if (request.method !== "POST") return jsonRes(405, { error: "Method not allowed." });
  if (env.HLO_NETWORK !== "devnet") {
    return jsonRes(404, { error: "Faucet is only enabled on Solana Devnet." });
  }
  if (!env.DEVNET_FAUCET_KEY || !env.DEVNET_USDC_MINT) {
    return jsonRes(503, { error: "Devnet faucet is not configured." });
  }

  let body: { wallet?: unknown; blockhash?: unknown; lastValidBlockHeight?: unknown };
  try {
    body = (await request.json()) as { wallet?: unknown; blockhash?: unknown; lastValidBlockHeight?: unknown };
  } catch {
    return jsonRes(400, { error: "Invalid JSON body." });
  }
  if (typeof body?.wallet !== "string" || !BASE58_RE.test(body.wallet)) {
    return jsonRes(400, { error: "Valid Solana wallet address required." });
  }

  try {
    const keyArr = JSON.parse(env.DEVNET_FAUCET_KEY) as number[];
    if (!Array.isArray(keyArr) || keyArr.length !== 64) {
      return jsonRes(500, { error: "Faucet key misconfigured." });
    }
    const authority = await createKeyPairSignerFromBytes(new Uint8Array(keyArr));
    const recipient = address(body.wallet);
    const mint = address(env.DEVNET_USDC_MINT);
    const recipientAta = await findAta(recipient, mint);

    const clientSuppliedBlockhash = typeof body.blockhash === "string" && BASE58_RE.test(body.blockhash);
    let latestBlockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
    let rpc: ReturnType<typeof createSolanaRpc> | null = null;

    if (clientSuppliedBlockhash) {
      latestBlockhash = {
        blockhash: body.blockhash as Blockhash,
        lastValidBlockHeight: BigInt(
          typeof body.lastValidBlockHeight === "string" || typeof body.lastValidBlockHeight === "number"
            ? body.lastValidBlockHeight
            : 0,
        ),
      };
    } else {
      rpc = createSolanaRpc(env.DEVNET_RPC_URL || DEFAULT_DEVNET_RPC);
      latestBlockhash = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    }

    const ixs = [
      createAtaIdempotentIx(authority.address, recipient, mint, recipientAta),
      mintToIx(mint, recipientAta, authority.address, FAUCET_AMOUNT_ATOMIC),
    ];

    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayerSigner(authority, tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => appendTransactionMessageInstructions(ixs, tx),
    );
    const signed = await signTransactionMessageWithSigners(msg);
    const wire = getBase64EncodedWireTransaction(signed);
    const sig = getSignatureFromTransaction(signed);

    let broadcast = false;
    if (rpc) {
      await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
      broadcast = true;
    }

    return jsonRes(200, {
      ok: true,
      amount: FAUCET_AMOUNT_USD,
      mint: env.DEVNET_USDC_MINT,
      signature: String(sig),
      broadcast,
      transaction: wire,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Faucet mint failed.";
    return jsonRes(502, { error: msg.slice(0, 180) });
  }
}
