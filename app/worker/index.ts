import { isBlocked } from "../src/geo/blocked.js";
import type { Cf, Env } from "./env.js";
import { handleDevnetFaucet } from "./faucet.js";
import { withSecurityHeaders } from "./headers.js";
import { handleJupiterProxy } from "./jupiter.js";

const BLOCKED_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HLO</title></head>' +
  '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0E1219;color:#F3F6F9;font-family:system-ui,sans-serif">' +
  "<p>HLO is not available in your region.</p></body></html>";

const api = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const SAFE_R2_KEY_RE = /^[a-z0-9/_-]+\.json$/i;

async function serveRewardsObject(pathname: string, env: Env): Promise<Response> {
  const key = pathname.slice("/rewards/".length);
  if (!key || key.startsWith("_") || key.includes("..") || !SAFE_R2_KEY_RE.test(key) || !env.REGISTRY?.get) {
    return api(404, "Not found.");
  }
  const obj = await env.REGISTRY.get(key);
  if (!obj || !obj.body) return api(404, "Not found.");
  const headers = new Headers();
  headers.set("content-type", obj.httpMetadata?.contentType || "application/json");
  const immutable = key.includes("/checkpoints/");
  headers.set("cache-control", immutable ? "public, max-age=31536000, immutable" : "no-store");
  const body =
    obj.httpMetadata?.contentEncoding === "gzip"
      ? obj.body.pipeThrough(new DecompressionStream("gzip"))
      : obj.body;
  return new Response(body, { status: 200, headers });
}

export async function handle(request: Request, env: Env, cf: Cf | undefined): Promise<Response> {
  if (isBlocked(cf?.country, cf?.regionCode)) {
    return withSecurityHeaders(
      new Response(BLOCKED_PAGE, {
        status: 451,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      }),
    );
  }
  const url = new URL(request.url);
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
  const res = await env.ASSETS.fetch(request);
  if (res.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
    void res.body?.cancel().catch(() => undefined);
    return withSecurityHeaders(await env.ASSETS.fetch(new Request(new URL("/", url), request)));
  }
  return withSecurityHeaders(res);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, (request as Request & { cf?: Cf }).cf);
  },
};
