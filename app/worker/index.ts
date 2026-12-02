import { isBlocked } from "../src/geo/blocked.js";
import type { Cf, Env } from "./env.js";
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
