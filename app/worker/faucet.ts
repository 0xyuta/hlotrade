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
import type { Env, RegistryBucket } from "./env.js";

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
const DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com";
const FALLBACK_DEVNET_RPC = "https://solana-devnet.api.onfinality.io/public";
const FAUCET_AMOUNT_USD = 1_000;
const FAUCET_AMOUNT_ATOMIC = 1_000_000_000n; // 1,000 * 10^6

export const WALLET_COOLDOWN_MS = 10 * 60 * 1_000; // 10 min per wallet
export const IP_COOLDOWN_MS = 60 * 1_000; // 60 sec per IP
export const MAX_CLAIMS_PER_HOUR = 30; // global cap to protect Devnet SOL gas

const memCooldowns = new Map<string, number>();

const enc = getAddressEncoder();

const jsonRes = (status: number, body: unknown, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
  });

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readR2Text(bucket: RegistryBucket | undefined, key: string): Promise<string | null> {
  if (!bucket?.get) return null;
  try {
    const obj = await bucket.get(key);
    if (!obj) return null;
    if (typeof obj.text === "function") return await obj.text();
    if (!obj.body) return null;
    return await new Response(obj.body).text();
  } catch {
    return null;
  }
}

async function writeR2Text(bucket: RegistryBucket | undefined, key: string, value: string): Promise<void> {
  if (!bucket?.put) return;
  try {
    await bucket.put(key, value, { httpMetadata: { contentType: "application/json" } });
  } catch {
    // non-fatal; in-memory cooldown still protects the isolate
  }
}

async function checkAndRecordRateLimits(args: {
  bucket?: RegistryBucket;
  wallet: string;
  ip: string | null;
  nowMs: number;
}): Promise<{ ok: true } | { ok: false; retryAfterSec: number; reason: string }> {
  const { bucket, wallet, ip, nowMs } = args;
  const walletKey = `_faucet/wallet/${wallet}`;
  const ipHash = ip ? (await sha256Hex(ip)).slice(0, 24) : null;
  const ipKey = ipHash ? `_faucet/ip/${ipHash}` : null;
  const hourKey = `_faucet/hour/${Math.floor(nowMs / 3_600_000)}`;

  // 1. Fast isolate-local check
  const memWalletUntil = memCooldowns.get(walletKey) ?? 0;
  if (memWalletUntil > nowMs) {
    const wait = Math.ceil((memWalletUntil - nowMs) / 1000);
    return { ok: false, retryAfterSec: wait, reason: `Wallet cooldown active. Try again in ${wait}s.` };
  }
  if (ipKey) {
    const memIpUntil = memCooldowns.get(ipKey) ?? 0;
    if (memIpUntil > nowMs) {
      const wait = Math.ceil((memIpUntil - nowMs) / 1000);
      return { ok: false, retryAfterSec: wait, reason: `Too many requests from this IP. Try again in ${wait}s.` };
    }
  }

  // 2. Persistent R2 check (survives isolate restarts & edge PoPs)
  const [walletRaw, ipRaw, hourRaw] = await Promise.all([
    readR2Text(bucket, walletKey),
    ipKey ? readR2Text(bucket, ipKey) : Promise.resolve(null),
    readR2Text(bucket, hourKey),
  ]);

  if (walletRaw) {
    const last = Number(JSON.parse(walletRaw)?.ts ?? 0);
    if (last + WALLET_COOLDOWN_MS > nowMs) {
      const wait = Math.ceil((last + WALLET_COOLDOWN_MS - nowMs) / 1000);
      memCooldowns.set(walletKey, last + WALLET_COOLDOWN_MS);
      return { ok: false, retryAfterSec: wait, reason: `Wallet cooldown active. Try again in ${wait}s.` };
    }
  }
  if (ipKey && ipRaw) {
    const last = Number(JSON.parse(ipRaw)?.ts ?? 0);
    if (last + IP_COOLDOWN_MS > nowMs) {
      const wait = Math.ceil((last + IP_COOLDOWN_MS - nowMs) / 1000);
      memCooldowns.set(ipKey, last + IP_COOLDOWN_MS);
      return { ok: false, retryAfterSec: wait, reason: `Too many requests from this IP. Try again in ${wait}s.` };
    }
  }
  const hourCount = hourRaw ? Number(JSON.parse(hourRaw)?.count ?? 0) : 0;
  if (hourCount >= MAX_CLAIMS_PER_HOUR) {
    return {
      ok: false,
      retryAfterSec: 300,
      reason: "Hourly Devnet faucet limit reached. Try again shortly.",
    };
  }

  // 3. Record cooldowns
  memCooldowns.set(walletKey, nowMs + WALLET_COOLDOWN_MS);
  if (ipKey) memCooldowns.set(ipKey, nowMs + IP_COOLDOWN_MS);
  await Promise.all([
    writeR2Text(bucket, walletKey, JSON.stringify({ ts: nowMs })),
    ipKey ? writeR2Text(bucket, ipKey, JSON.stringify({ ts: nowMs })) : Promise.resolve(),
    writeR2Text(bucket, hourKey, JSON.stringify({ count: hourCount + 1, ts: nowMs })),
  ]);

  return { ok: true };
}

export function resetFaucetRateLimitCacheForTests() {
  memCooldowns.clear();
}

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
 * Devnet-only 1-click test-USDC faucet (`POST /api/faucet`) with persistent per-wallet (10 min),
 * per-IP (60 sec), and hourly global rate limiting to protect the Devnet SOL fee payer.
 */
export async function handleDevnetFaucet(
  request: Request,
  env: Pick<Env, "HLO_NETWORK" | "DEVNET_FAUCET_KEY" | "DEVNET_USDC_MINT" | "DEVNET_RPC_URL"> & {
    REGISTRY?: RegistryBucket;
  },
  nowMs: number = Date.now(),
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

  const clientIp =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null;

  const limit = await checkAndRecordRateLimits({
    bucket: env.REGISTRY,
    wallet: body.wallet,
    ip: clientIp,
    nowMs,
  });
  if (!limit.ok) {
    return jsonRes(429, { error: limit.reason }, { "retry-after": String(limit.retryAfterSec) });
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
      const candidates = [DEFAULT_DEVNET_RPC, env.DEVNET_RPC_URL || FALLBACK_DEVNET_RPC].filter(
        (v, i, a) => Boolean(v) && a.indexOf(v) === i,
      );
      let bh: { blockhash: Blockhash; lastValidBlockHeight: bigint } | null = null;
      let lastErr: unknown;
      for (const url of candidates) {
        try {
          const candidateRpc = createSolanaRpc(url);
          bh = (await candidateRpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
          rpc = candidateRpc;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!bh) throw lastErr ?? new Error("Could not fetch Devnet blockhash.");
      latestBlockhash = bh;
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
