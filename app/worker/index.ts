import { isBlocked } from "../src/geo/blocked.js";
import {
  DEFAULT_PUBLIC_ORIGIN,
  handleActionsManifest,
  handleBetAction,
  injectBetOgMeta,
  loadBetSummaryForWorker,
} from "./actions.js";
import type { Cf, Env } from "./env.js";
import { handleDevnetFaucet } from "./faucet.js";
import { withSecurityHeaders } from "./headers.js";
import { handleJupiterProxy } from "./jupiter.js";
import { landingHtmlResponse } from "./landing.js";

const BLOCKED_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HLO</title></head>' +
  '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F8FA;color:#0F172A;font-family:system-ui,sans-serif">' +
  "<p>HLO is not available in your region.</p></body></html>";

const api = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const SAFE_R2_KEY_RE = /^[a-z0-9/_-]+\.(?:json|png)$/i;
const BET_PAGE_RE = /^\/(?:predict|bet)\/([1-9]\d{0,17})\/?$/;
const ACTION_BET_RE = /^\/api\/actions\/bet\/([^/]+)\/?$/;
const ROOT_ASSET_RE = /^\/(?:halo\.svg|og-default\.png|blink-icon\.png)$/;
const APP_REDIRECT_RE = /^\/(?:predict|bet|rewards|explore|about|tokenomics|swap)(?:\/|$)/;

function withHtmlNoCache(res: Response): Response {
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().includes("text/html")) return res;
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-cache");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function serveRewardsObject(pathname: string, env: Env): Promise<Response> {
  const key = pathname.slice("/rewards/".length);
  if (!key || key.startsWith("_") || key.includes("..") || !SAFE_R2_KEY_RE.test(key) || !env.REGISTRY?.get) {
    return api(404, "Not found.");
  }
  const obj = await env.REGISTRY.get(key);
  if (!obj || !obj.body) return api(404, "Not found.");
  const isPng = key.toLowerCase().endsWith(".png");
  const headers = new Headers();
  headers.set("content-type", obj.httpMetadata?.contentType || (isPng ? "image/png" : "application/json"));
  const immutable = key.includes("/checkpoints/") || key.includes("/epochs/");
  headers.set(
    "cache-control",
    immutable ? "public, max-age=31536000, immutable" : isPng ? "public, max-age=300, stale-while-revalidate=600" : "no-store",
  );
  const body =
    obj.httpMetadata?.contentEncoding === "gzip"
      ? obj.body.pipeThrough(new DecompressionStream("gzip"))
      : obj.body;
  return new Response(body, { status: 200, headers });
}

export async function handle(request: Request, env: Env, cf: Cf | undefined): Promise<Response> {
  const url = new URL(request.url);

  // Solana Actions v2 (Blinks) manifest & endpoints carry required CORS + X-Action headers
  if (url.pathname === "/actions.json") {
    return handleActionsManifest(request);
  }
  const actionMatch = ACTION_BET_RE.exec(url.pathname);
  if (actionMatch) {
    if (request.method !== "OPTIONS" && isBlocked(cf?.country, cf?.regionCode)) {
      return withSecurityHeaders(api(451, "HLO is not available in your region."));
    }
    return handleBetAction(request, actionMatch[1], env);
  }

  if (isBlocked(cf?.country, cf?.regionCode)) {
    return withSecurityHeaders(
      new Response(BLOCKED_PAGE, {
        status: 451,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      }),
    );
  }

  if (url.pathname.startsWith("/rewards/")) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return withSecurityHeaders(api(405, "Method not allowed."));
    }
    return withSecurityHeaders(await serveRewardsObject(url.pathname, env));
  }
  if (url.pathname === "/api/faucet") {
    return withSecurityHeaders(await handleDevnetFaucet(request, env));
  }
  if (url.pathname.startsWith("/api/jup/")) {
    return withSecurityHeaders(await handleJupiterProxy(request, env));
  }
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return withSecurityHeaders(api(404, "Not found."));
  }
  if (url.hostname.startsWith("www.")) {
    return withSecurityHeaders(
      Response.redirect(`https://${url.hostname.slice("www.".length)}${url.pathname}${url.search}`, 301),
    );
  }

  // Root marketing domain (`https://hlotrade.xyz`): ultra-minimal dark intro landing leading into `https://app.hlotrade.xyz`
  if (url.hostname === "hlotrade.xyz") {
    const appOrigin = env.PUBLIC_ORIGIN?.trim() || DEFAULT_PUBLIC_ORIGIN;
    if (ROOT_ASSET_RE.test(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
      return withSecurityHeaders(await env.ASSETS.fetch(request));
    }
    if (APP_REDIRECT_RE.test(url.pathname)) {
      return withSecurityHeaders(
        Response.redirect(`${appOrigin.replace(/\/$/, "")}${url.pathname}${url.search}`, 302),
      );
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return withSecurityHeaders(api(405, "Method not allowed."));
    }
    return withSecurityHeaders(landingHtmlResponse(appOrigin, request.method === "HEAD"));
  }

  // Dynamic Open Graph / Twitter Card meta injection for shared `/predict/:id` and `/bet/:id` links
  const betMatch = BET_PAGE_RE.exec(url.pathname);
  if (betMatch && (request.method === "GET" || request.method === "HEAD")) {
    const indexRes = await env.ASSETS.fetch(
      new Request(new URL("/", url), { method: request.method, headers: request.headers }),
    );
    if (request.method === "GET" && indexRes.ok) {
      try {
        const bet = await loadBetSummaryForWorker(BigInt(betMatch[1]), env);
        if (bet) {
          const html = await indexRes.text();
          const origin = env.PUBLIC_ORIGIN?.trim() || DEFAULT_PUBLIC_ORIGIN;
          const clusterPrefix = env.HLO_NETWORK === "solana" ? "mainnet-beta" : "devnet";
          const rewritten = injectBetOgMeta(html, bet, origin, clusterPrefix);
          const headers = new Headers(indexRes.headers);
          headers.set("content-type", "text/html; charset=utf-8");
          headers.set("cache-control", "no-cache");
          return withSecurityHeaders(new Response(rewritten, { status: 200, headers }));
        }
      } catch {
        // Fall back to base SPA HTML (with og-default.png) if R2/RPC lookup fails
      }
    }
    return withSecurityHeaders(withHtmlNoCache(indexRes));
  }

  const res = await env.ASSETS.fetch(request);
  if (res.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
    void res.body?.cancel().catch(() => undefined);
    const spaRes = await env.ASSETS.fetch(new Request(new URL("/", url), { method: request.method, headers: request.headers }));
    return withSecurityHeaders(withHtmlNoCache(spaRes));
  }
  return withSecurityHeaders(withHtmlNoCache(res));
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, (request as Request & { cf?: Cf }).cf);
  },
};
