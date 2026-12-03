import type { AppConfig } from "./validate.js";

const FONTS_CSS = "https://fonts.googleapis.com";
const FONTS_FILES = "https://fonts.gstatic.com";
const CF_INSIGHTS_SCRIPT = "https://static.cloudflareinsights.com";
const CF_INSIGHTS_CONNECT = "https://cloudflareinsights.com";

/** Phoenix CDN hosts market logo SVGs (`metadata.logoUri`). */
export const COIN_ICONS_ORIGIN = "https://phoenixcdn.trade";

/** Origins the Solana browser app connects to. */
export function connectSources(c: AppConfig | null): string[] {
  if (!c) return ["'none'"];
  const s = new Set<string>(["'self'", CF_INSIGHTS_CONNECT]);
  for (const u of [c.solanaRpc, c.phoenixApi, c.phoenixWs, c.rewardsBase, c.jupiterApi]) {
    if (u.startsWith("/")) continue; // covered by 'self'
    const parsed = new URL(u);
    s.add(parsed.origin);
    // Allow matching ws(s) origin for Solana RPC subscriptions
    if (u === c.solanaRpc) {
      const ws = new URL(u);
      ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
      s.add(ws.origin);
    }
  }
  return [...s];
}

export function cspFor(c: AppConfig | null): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${CF_INSIGHTS_SCRIPT}`,
    `style-src 'self' 'unsafe-inline' ${FONTS_CSS}`,
    `font-src ${FONTS_FILES}`,
    `img-src 'self' data: ${COIN_ICONS_ORIGIN}`,
    `connect-src ${connectSources(c).join(" ")}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
