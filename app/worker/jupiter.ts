import type { Env } from "./env.js";

const DEFAULT_JUPITER_API = "https://api.jup.ag/swap/v1";
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const UINT_RE = /^\d{1,20}$/;

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/**
 * Server-side Jupiter Swap V1 proxy (`/api/jup/quote` and `/api/jup/swap`).
 * Keeps `JUPITER_API_KEY` strictly in Cloudflare Worker secrets—never in client JS.
 */
export async function handleJupiterProxy(
  request: Request,
  env: Pick<Env, "JUPITER_API_KEY" | "JUPITER_API_URL">,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const sub = url.pathname.slice("/api/jup".length);
  const upstreamBase = (env.JUPITER_API_URL || DEFAULT_JUPITER_API).replace(/\/$/, "");
  const headers: Record<string, string> = { accept: "application/json" };
  if (env.JUPITER_API_KEY) headers["x-api-key"] = env.JUPITER_API_KEY;

  if (sub === "/quote") {
    if (request.method !== "GET") return jsonRes(405, { error: "Method not allowed." });
    const inputMint = url.searchParams.get("inputMint") ?? "";
    const outputMint = url.searchParams.get("outputMint") ?? "";
    const amount = url.searchParams.get("amount") ?? "";
    const slippageBps = url.searchParams.get("slippageBps") ?? "50";
    if (!BASE58_RE.test(inputMint) || !BASE58_RE.test(outputMint)) {
      return jsonRes(400, { error: "Invalid mint address." });
    }
    if (!UINT_RE.test(amount) || BigInt(amount) <= 0n) {
      return jsonRes(400, { error: "Invalid amount." });
    }
    const bps = Number(slippageBps);
    if (!Number.isInteger(bps) || bps < 1 || bps > 5_000) {
      return jsonRes(400, { error: "Invalid slippageBps." });
    }

    const q = new URLSearchParams({
      inputMint,
      outputMint,
      amount,
      slippageBps: String(bps),
      restrictIntermediateTokens: url.searchParams.get("restrictIntermediateTokens") === "false" ? "false" : "true",
    });
    if (url.searchParams.get("onlyDirectRoutes") === "true") {
      q.set("onlyDirectRoutes", "true");
    }

    try {
      const upstream = await fetchFn(`${upstreamBase}/quote?${q}`, { headers });
      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    } catch {
      return jsonRes(502, { error: "Jupiter quote upstream unavailable." });
    }
  }

  if (sub === "/swap") {
    if (request.method !== "POST") return jsonRes(405, { error: "Method not allowed." });
    let body: { quoteResponse?: unknown; userPublicKey?: unknown };
    try {
      body = (await request.json()) as { quoteResponse?: unknown; userPublicKey?: unknown };
    } catch {
      return jsonRes(400, { error: "Invalid JSON body." });
    }
    if (
      !body ||
      typeof body.userPublicKey !== "string" ||
      !BASE58_RE.test(body.userPublicKey) ||
      !body.quoteResponse ||
      typeof body.quoteResponse !== "object"
    ) {
      return jsonRes(400, { error: "Missing quoteResponse or valid userPublicKey." });
    }

    try {
      const upstream = await fetchFn(`${upstreamBase}/swap`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          quoteResponse: body.quoteResponse,
          userPublicKey: body.userPublicKey,
          wrapAndUnwrapSol: false,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: "auto",
        }),
      });
      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    } catch {
      return jsonRes(502, { error: "Jupiter swap upstream unavailable." });
    }
  }

  return jsonRes(404, { error: "Not found." });
}
