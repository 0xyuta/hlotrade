import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import {
  BET_ACTION_CU,
  buildJoinBetIx,
  decodeBet,
  findBetPda,
  findPositionPda,
  FORMAT_DUEL_1V1,
  MODE_PHOENIX_PRICE,
  SIDE_NO,
  SIDE_YES,
  STATUS_DISPUTED,
  STATUS_LOCKED,
  STATUS_OPEN,
  STATUS_PROPOSED,
  STATUS_REFUNDED,
  STATUS_SETTLED,
  type BetAccountData,
} from "../src/solana/betsProgram.js";
import { decodeBase64Bytes } from "../src/solana/hloProgram.js";
import { assertTxSizeWithinLimit, buildComputeBudgetIxs } from "../src/wallet/tx.js";
import type { Env } from "./env.js";

export const DEFAULT_PUBLIC_ORIGIN = "https://app.hlotrade.xyz";
export const DEFAULT_DEVNET_BETS_PROGRAM_ID = "BV3VGoncgGL7k48M9N4MnTSdx5wskMiR7Prsy8tsvTwK";
export const DEFAULT_DEVNET_USDC_MINT = "BnqRtDAgphc1FbyKAR2taC1gC12xZ7SJRUNjP5hnyXZf";
export const DEVNET_RPC_PRIMARY = "https://solana-devnet.api.onfinality.io/public";
export const DEVNET_RPC_FALLBACK = "https://api.devnet.solana.com";
export const SOLANA_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

export const ACTIONS_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": "2.2",
  "X-Blockchain-Ids": SOLANA_DEVNET_CAIP2,
};

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BET_ID_RE = /^[1-9]\d{0,17}$/;
const b64Dec = getBase64Decoder();
const txEnc = getTransactionEncoder();

export interface WorkerBetSummary {
  betId: bigint;
  title: string;
  format: "duel" | "group";
  mode: "price" | "referee";
  status: "open" | "locked" | "proposed" | "disputed" | "settled" | "refunded";
  creator: string;
  creatorSide: "yes" | "no";
  duelStake: bigint;
  yesTotal: bigint;
  noTotal: bigint;
  yesCount: number;
  noCount: number;
  lockTime: number;
  expiryTime: number;
  marketSymbol: string;
  targetPrice1e6: bigint;
  comparator: "gte" | "lt";
  winningSide: "none" | "yes" | "no";
  referees: string[];
}

export interface ActionsDeps {
  fetchBetOnChain?: (betId: bigint, env: Env) => Promise<BetAccountData | null>;
  checkPositionExists?: (betId: bigint, account: string, env: Env) => Promise<boolean>;
  fetchLatestBlockhash?: (env: Env) => Promise<{ blockhash: Blockhash; lastValidBlockHeight: bigint }>;
  nowSec?: () => number;
}

export function actionsJsonResponse(status: number, body: unknown, cacheControl = "no-store"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": cacheControl,
      ...ACTIONS_CORS_HEADERS,
    },
  });
}

export function actionsOptionsResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "public, max-age=86400",
      ...ACTIONS_CORS_HEADERS,
    },
  });
}

function rpcCandidates(env: Env): string[] {
  const list: string[] = [];
  if (env.DEVNET_RPC_URL?.trim()) list.push(env.DEVNET_RPC_URL.trim());
  if (!list.includes(DEVNET_RPC_FALLBACK)) list.push(DEVNET_RPC_FALLBACK);
  if (!list.includes(DEVNET_RPC_PRIMARY)) list.push(DEVNET_RPC_PRIMARY);
  return list;
}

function betsProgramIdForEnv(env: Env): Address {
  return address(env.DEVNET_BETS_PROGRAM_ID?.trim() || DEFAULT_DEVNET_BETS_PROGRAM_ID);
}

function usdcMintForEnv(env: Env): Address {
  return address(env.DEVNET_USDC_MINT?.trim() || DEFAULT_DEVNET_USDC_MINT);
}

function publicOriginForEnv(env: Env, requestUrl?: string): string {
  if (env.PUBLIC_ORIGIN?.trim()) return env.PUBLIC_ORIGIN.trim().replace(/\/$/, "");
  if (requestUrl) {
    try {
      const u = new URL(requestUrl);
      if (u.protocol === "https:") return u.origin;
    } catch {
      // fall through
    }
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

export function fmtDollars(microUsdc: bigint): string {
  const whole = microUsdc / 1_000_000n;
  const cents = Number((microUsdc % 1_000_000n) / 10_000n);
  return cents === 0 ? `$${whole.toString()}` : `$${whole.toString()}.${String(cents).padStart(2, "0")}`;
}

export function accountToSummary(bet: BetAccountData): WorkerBetSummary {
  const statusMap: Record<number, WorkerBetSummary["status"]> = {
    [STATUS_OPEN]: "open",
    [STATUS_LOCKED]: "locked",
    [STATUS_PROPOSED]: "proposed",
    [STATUS_DISPUTED]: "disputed",
    [STATUS_SETTLED]: "settled",
    [STATUS_REFUNDED]: "refunded",
  };
  return {
    betId: bet.betId,
    title: bet.title,
    format: bet.format === FORMAT_DUEL_1V1 ? "duel" : "group",
    mode: bet.mode === MODE_PHOENIX_PRICE ? "price" : "referee",
    status: statusMap[bet.status] ?? "open",
    creator: bet.creator,
    creatorSide: bet.creatorSide === SIDE_YES ? "yes" : "no",
    duelStake: bet.duelStake,
    yesTotal: bet.yesTotal,
    noTotal: bet.noTotal,
    yesCount: bet.yesCount,
    noCount: bet.noCount,
    lockTime: Number(bet.lockTime),
    expiryTime: Number(bet.expiryTime),
    marketSymbol: bet.marketSymbol,
    targetPrice1e6: bet.targetPrice1e6,
    comparator: bet.comparator === 0 ? "gte" : "lt",
    winningSide: bet.winningSide === SIDE_YES ? "yes" : bet.winningSide === SIDE_NO ? "no" : "none",
    referees: bet.referees.slice(0, bet.refereeCount),
  };
}

async function fetchBetOnChainDefault(betId: bigint, env: Env): Promise<BetAccountData | null> {
  const programId = betsProgramIdForEnv(env);
  const pda = await findBetPda(betId, programId);
  let lastErr: unknown;
  for (const url of rpcCandidates(env)) {
    try {
      const rpc = createSolanaRpc(url);
      const res = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
      if (!res.value) return null;
      return decodeBet(pda, decodeBase64Bytes(res.value.data[0]));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error("Could not reach Solana Devnet RPC.");
}

async function checkPositionExistsDefault(betId: bigint, account: string, env: Env): Promise<boolean> {
  const programId = betsProgramIdForEnv(env);
  const pda = await findPositionPda(betId, address(account), programId);
  for (const url of rpcCandidates(env)) {
    try {
      const rpc = createSolanaRpc(url);
      const res = await rpc.getAccountInfo(pda, { encoding: "base64", commitment: "confirmed" }).send();
      return Boolean(res.value);
    } catch {
      // try next RPC
    }
  }
  return false;
}

async function fetchLatestBlockhashDefault(env: Env): Promise<{ blockhash: Blockhash; lastValidBlockHeight: bigint }> {
  let lastErr: unknown;
  for (const url of rpcCandidates(env)) {
    try {
      const rpc = createSolanaRpc(url);
      return (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error("Could not fetch fresh blockhash from Solana Devnet RPC.");
}

/** Loads bet summary from R2 `devnet/bets/<id>.json` with automatic live RPC fallback. */
export async function loadBetSummaryForWorker(
  betId: bigint,
  env: Env,
  deps: ActionsDeps = {},
): Promise<WorkerBetSummary | null> {
  const r2Key = `${env.HLO_NETWORK === "solana" ? "mainnet-beta" : "devnet"}/bets/${betId.toString()}.json`;
  if (env.REGISTRY?.get) {
    try {
      const obj = await env.REGISTRY.get(r2Key);
      if (obj) {
        const text = typeof obj.text === "function" ? await obj.text() : obj.body ? await new Response(obj.body).text() : null;
        if (text) {
          const j = JSON.parse(text) as Record<string, unknown>;
          return {
            betId: BigInt(String(j.betId ?? betId)),
            title: String(j.title ?? `Bet #${betId}`),
            format: j.format === "group" ? "group" : "duel",
            mode: j.mode === "referee" ? "referee" : "price",
            status: (j.status as WorkerBetSummary["status"]) ?? "open",
            creator: String(j.creator ?? ""),
            creatorSide: j.creatorSide === "no" ? "no" : "yes",
            duelStake: BigInt(String(j.duelStake ?? "0")),
            yesTotal: BigInt(String(j.yesTotal ?? "0")),
            noTotal: BigInt(String(j.noTotal ?? "0")),
            yesCount: Number(j.yesCount ?? 0),
            noCount: Number(j.noCount ?? 0),
            lockTime: Number(j.lockTime ?? 0),
            expiryTime: Number(j.expiryTime ?? 0),
            marketSymbol: String(j.marketSymbol ?? ""),
            targetPrice1e6: BigInt(String(j.targetPrice1e6 ?? "0")),
            comparator: j.comparator === "lt" ? "lt" : "gte",
            winningSide: j.winningSide === "yes" ? "yes" : j.winningSide === "no" ? "no" : "none",
            referees: Array.isArray(j.referees) ? (j.referees as string[]) : [],
          };
        }
      }
    } catch {
      // Fall through to live on-chain RPC
    }
  }
  const onChain = await (deps.fetchBetOnChain ?? fetchBetOnChainDefault)(betId, env);
  return onChain ? accountToSummary(onChain) : null;
}

/** Handles `GET /actions.json` and `OPTIONS /actions.json` per Solana Actions v2 spec. */
export function handleActionsManifest(request: Request): Response {
  if (request.method === "OPTIONS") return actionsOptionsResponse();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return actionsJsonResponse(405, { message: "Method not allowed." });
  }
  return actionsJsonResponse(
    200,
    {
      rules: [
        { pathPattern: "/bet/*", apiPath: "/api/actions/bet/*" },
        { pathPattern: "/bet/**", apiPath: "/api/actions/bet/**" },
      ],
    },
    "public, max-age=300",
  );
}

function parseDollarAmountToMicroUsdc(raw: string | null): bigint | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^\$/, "");
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  const whole = BigInt(m[1]);
  const cents = BigInt((m[2] ?? "").padEnd(2, "0"));
  const micro = whole * 1_000_000n + cents * 10_000n;
  return micro > 0n ? micro : null;
}

/** Handles `OPTIONS/GET/POST /api/actions/bet/:id` (Solana Actions v2 Blinks — zero server signing). */
export async function handleBetAction(
  request: Request,
  betIdStr: string,
  env: Env,
  deps: ActionsDeps = {},
): Promise<Response> {
  if (request.method === "OPTIONS") return actionsOptionsResponse();
  if (!BET_ID_RE.test(betIdStr)) {
    return actionsJsonResponse(400, { message: "Invalid bet ID." });
  }
  const betId = BigInt(betIdStr);
  const nowSec = (deps.nowSec ?? (() => Math.floor(Date.now() / 1000)))();
  const origin = publicOriginForEnv(env, request.url);
  const icon = `${origin}/blink-icon.png`;

  if (request.method === "GET") {
    let bet: WorkerBetSummary | null;
    try {
      bet = await loadBetSummaryForWorker(betId, env, deps);
    } catch {
      return actionsJsonResponse(502, { message: "Could not load bet details right now." });
    }
    if (!bet) return actionsJsonResponse(404, { message: `Bet #${betIdStr} not found.` });

    const totalPot = bet.yesTotal + bet.noTotal;
    const isOpenNow = bet.status === "open" && nowSec < bet.lockTime;
    const kindText = bet.format === "duel" ? "1-on-1 Bet" : "Group Pool";
    const settleText = bet.mode === "price" ? `Live ${bet.marketSymbol} price (auto-settled)` : "Friend-refereed";

    if (!isOpenNow) {
      const label =
        bet.status === "settled"
          ? `Finished — ${bet.winningSide.toUpperCase()} won!`
          : bet.status === "refunded"
            ? "Refunded (99% returned)"
            : bet.status === "locked" || (bet.status === "open" && nowSec >= bet.lockTime)
              ? "Locked in — waiting for result"
              : "Result check in progress";
      return actionsJsonResponse(200, {
        type: "action",
        icon,
        title: bet.title,
        description: `${kindText} · ${fmtDollars(totalPot)} pot · ${settleText}. Win the pot, or earn HLO.`,
        label,
        disabled: true,
      });
    }

    if (bet.format === "duel") {
      const oppSide: "yes" | "no" = bet.creatorSide === "yes" ? "no" : "yes";
      const stakeLabel = fmtDollars(bet.duelStake);
      const stakeParam = (Number(bet.duelStake) / 1_000_000).toFixed(2).replace(/\.00$/, "");
      return actionsJsonResponse(200, {
        type: "action",
        icon,
        title: bet.title,
        description: `1-on-1 Bet · Creator backed ${bet.creatorSide.toUpperCase()} with ${stakeLabel}. ${settleText}. Winner takes 98% of the pot; if you lose, you still earn HLO.`,
        label: `Take ${oppSide.toUpperCase()} (${stakeLabel})`,
        links: {
          actions: [
            {
              type: "transaction",
              label: `Take ${oppSide.toUpperCase()} (${stakeLabel})`,
              href: `/api/actions/bet/${betIdStr}?side=${oppSide}&amount=${stakeParam}`,
            },
          ],
        },
      });
    }

    return actionsJsonResponse(200, {
      type: "action",
      icon,
      title: bet.title,
      description: `Group Pool · ${fmtDollars(totalPot)} pot (${fmtDollars(bet.yesTotal)} YES / ${fmtDollars(bet.noTotal)} NO) · ${settleText}. Win the pot, or earn HLO.`,
      label: "Join Pool",
      links: {
        actions: [
          {
            type: "transaction",
            label: "Bet YES",
            href: `/api/actions/bet/${betIdStr}?side=yes&amount={amount}`,
            parameters: [{ name: "amount", label: "Amount in $ (min $1)", required: true }],
          },
          {
            type: "transaction",
            label: "Bet NO",
            href: `/api/actions/bet/${betIdStr}?side=no&amount={amount}`,
            parameters: [{ name: "amount", label: "Amount in $ (min $1)", required: true }],
          },
        ],
      },
    });
  }

  if (request.method !== "POST") {
    return actionsJsonResponse(405, { message: "Method not allowed." });
  }

  // POST: Strictly validate against LIVE on-chain Bet PDA and build unsigned [ComputeBudget, join_bet]
  let body: { account?: unknown };
  try {
    body = (await request.json()) as { account?: unknown };
  } catch {
    return actionsJsonResponse(400, { message: "Invalid JSON body." });
  }
  if (typeof body?.account !== "string" || !BASE58_RE.test(body.account)) {
    return actionsJsonResponse(400, { message: "A valid Solana wallet address is required." });
  }
  const caller = body.account;

  const url = new URL(request.url);
  const sideParam = url.searchParams.get("side")?.toLowerCase();
  if (sideParam !== "yes" && sideParam !== "no") {
    return actionsJsonResponse(400, { message: "Choose side=yes or side=no." });
  }
  const sideNum = sideParam === "yes" ? SIDE_YES : SIDE_NO;

  let onChainBet: BetAccountData | null;
  try {
    onChainBet = await (deps.fetchBetOnChain ?? fetchBetOnChainDefault)(betId, env);
  } catch {
    return actionsJsonResponse(502, { message: "Could not read live bet state from Solana Devnet." });
  }
  if (!onChainBet) {
    return actionsJsonResponse(404, { message: `Bet #${betIdStr} not found on-chain.` });
  }

  if (onChainBet.status !== STATUS_OPEN) {
    return actionsJsonResponse(400, { message: "This bet is no longer open to join." });
  }
  if (nowSec >= Number(onChainBet.lockTime)) {
    return actionsJsonResponse(400, { message: "The join window for this bet has closed." });
  }
  const activeRefs = onChainBet.referees.slice(0, onChainBet.refereeCount);
  if (activeRefs.includes(address(caller))) {
    return actionsJsonResponse(400, { message: "Referees cannot join bets they are judging." });
  }

  let amountMicro: bigint;
  if (onChainBet.format === FORMAT_DUEL_1V1) {
    if (caller === onChainBet.creator) {
      return actionsJsonResponse(400, { message: "You created this 1-on-1 bet — send the link to a friend to take the other side." });
    }
    if (sideNum === onChainBet.creatorSide) {
      const opp = onChainBet.creatorSide === SIDE_YES ? "NO" : "YES";
      return actionsJsonResponse(400, { message: `In a 1-on-1 bet, pick the opposite side (${opp}).` });
    }
    const parsed = parseDollarAmountToMicroUsdc(url.searchParams.get("amount"));
    if (parsed !== null && parsed !== onChainBet.duelStake) {
      return actionsJsonResponse(400, {
        message: `1-on-1 bets require matching the exact stake (${fmtDollars(onChainBet.duelStake)}).`,
      });
    }
    amountMicro = onChainBet.duelStake;
  } else {
    const parsed = parseDollarAmountToMicroUsdc(url.searchParams.get("amount"));
    if (!parsed || parsed < 1_000_000n) {
      return actionsJsonResponse(400, { message: "Enter an amount of at least $1." });
    }
    amountMicro = parsed;
  }

  const alreadyJoined = await (deps.checkPositionExists ?? checkPositionExistsDefault)(betId, caller, env);
  if (alreadyJoined) {
    return actionsJsonResponse(400, { message: "This wallet has already joined this bet." });
  }

  try {
    const latestBlockhash = await (deps.fetchLatestBlockhash ?? fetchLatestBlockhashDefault)(env);
    const joinIx = await buildJoinBetIx({
      user: address(caller),
      usdcMint: usdcMintForEnv(env),
      programId: betsProgramIdForEnv(env),
      betId,
      side: sideNum,
      amount: amountMicro,
    });
    const ixs = [...buildComputeBudgetIxs(BET_ACTION_CU, 5_000n), joinIx];
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayer(address(caller), tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => appendTransactionMessageInstructions(ixs, tx),
    );
    const compiled = compileTransaction(message);
    const wireBytes = new Uint8Array(txEnc.encode(compiled));
    assertTxSizeWithinLimit(wireBytes, "Join bet transaction");
    const txBase64 = b64Dec.decode(wireBytes);

    return actionsJsonResponse(200, {
      type: "transaction",
      transaction: txBase64,
      message: `Joining "${onChainBet.title}" on ${sideParam.toUpperCase()} for ${fmtDollars(amountMicro)}.`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not build join transaction.";
    return actionsJsonResponse(502, { message: msg.slice(0, 180) });
  }
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Injects dynamic chat-friendly Open Graph & Twitter Card metadata into HTML for `GET /bet/:id`. */
export function injectBetOgMeta(html: string, bet: WorkerBetSummary, origin: string): string {
  const cleanOrigin = origin.replace(/\/$/, "");
  const totalPot = bet.yesTotal + bet.noTotal;
  const pageUrl = `${cleanOrigin}/bet/${bet.betId.toString()}`;
  const ogImage = `${cleanOrigin}/og-default.png`;

  const ogTitle =
    bet.format === "duel" && bet.status === "open"
      ? `Bet ${fmtDollars(bet.duelStake)}: ${bet.title} — HLO`
      : `${bet.title} (${fmtDollars(totalPot)} pot) — HLO`;

  const opp = bet.creatorSide === "yes" ? "NO" : "YES";
  const ogDesc =
    bet.status === "settled"
      ? `${bet.winningSide.toUpperCase()} won the ${fmtDollars(totalPot)} pot! Win the pot, or earn HLO.`
      : bet.status === "refunded"
        ? `Bet refunded (99% returned) on HLO.`
        : bet.format === "duel"
          ? `1-on-1 bet · ${fmtDollars(bet.duelStake)} backed ${bet.creatorSide.toUpperCase()} · Take ${opp} on app.hlotrade.xyz. Win the pot, or earn HLO.`
          : `Group pool · ${fmtDollars(totalPot)} pot (${fmtDollars(bet.yesTotal)} YES / ${fmtDollars(bet.noTotal)} NO). Win the pot, or earn HLO.`;

  const eTitle = escapeHtmlAttr(ogTitle);
  const eDesc = escapeHtmlAttr(ogDesc);
  const eUrl = escapeHtmlAttr(pageUrl);
  const eImg = escapeHtmlAttr(ogImage);

  // Strip static default OG/Twitter/description/title tags and inject bet-specific ones cleanly
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(/<meta\s+(?:name|property)="(?:description|og:[^"]+|twitter:[^"]+)"[^>]*>\s*/gi, "");

  const tags = [
    `    <title>${eTitle}</title>`,
    `    <meta name="description" content="${eDesc}" />`,
    `    <meta property="og:site_name" content="HLO" />`,
    `    <meta property="og:type" content="website" />`,
    `    <meta property="og:url" content="${eUrl}" />`,
    `    <meta property="og:title" content="${eTitle}" />`,
    `    <meta property="og:description" content="${eDesc}" />`,
    `    <meta property="og:image" content="${eImg}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${eTitle}" />`,
    `    <meta name="twitter:description" content="${eDesc}" />`,
    `    <meta name="twitter:image" content="${eImg}" />`,
  ].join("\n");

  return stripped.replace(/<\/head>/i, `${tags}\n  </head>`);
}
