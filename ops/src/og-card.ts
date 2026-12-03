import { Resvg } from "@resvg/resvg-js";
import type { BetPublicView } from "./checkpoint-files.js";

export const OG_CARD_WIDTH = 1200;
export const OG_CARD_HEIGHT = 630;
export const OG_CARD_RENDER_VERSION = "v1";

const DEFAULT_ORIGIN = "https://app.hlotrade.xyz";

/** Exact canonical HLO logo defs + shapes from `app/public/halo.svg` & `app/src/ui/Logo.tsx` (512x512 coords). */
function canonicalHaloLogoDefs(prefix: string): string {
  return (
    `<linearGradient id="${prefix}-b" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#061716"/>` +
    `<stop offset="1" stop-color="#0B2A28"/>` +
    `</linearGradient>` +
    `<linearGradient id="${prefix}-r" gradientUnits="userSpaceOnUse" x1="150" y1="410" x2="360" y2="100">` +
    `<stop offset="0" stop-color="#0ABAB5"/>` +
    `<stop offset=".55" stop-color="#3FE6DF"/>` +
    `<stop offset="1" stop-color="#D9FFFD"/>` +
    `</linearGradient>` +
    `<mask id="${prefix}-m" maskUnits="userSpaceOnUse" x="-50" y="-50" width="612" height="612">` +
    `<rect x="-50" y="-50" width="612" height="612" fill="white"/>` +
    `<ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="black"/>` +
    `</mask>`
  );
}

function canonicalHaloLogoGroup(prefix: string, x: number, y: number, size: number): string {
  const scale = (size / 512).toFixed(6);
  return (
    `<g transform="translate(${x} ${y}) scale(${scale})">` +
    `<circle cx="256" cy="256" r="256" fill="url(#${prefix}-b)"/>` +
    `<line x1="162.7" y1="405.3" x2="349.3" y2="106.7" stroke="url(#${prefix}-r)" stroke-width="56" stroke-linecap="round" mask="url(#${prefix}-m)"/>` +
    `<ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="none" stroke="url(#${prefix}-r)" stroke-width="60"/>` +
    `</g>`
  );
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function fmtUsdExact(microStr: string): string {
  const micro = BigInt(microStr || "0");
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / 1_000_000n;
  const cents = Number((abs % 1_000_000n) / 10_000n);
  const wholeFmt = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const s = cents === 0 ? `$${wholeFmt}` : `$${wholeFmt}.${String(cents).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

function fmtPx(price1e6Str: string): string {
  const v = Number(BigInt(price1e6Str || "0")) / 1e6;
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (v >= 1) return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function truncateChars(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function wrapText(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(" ");
        lines.push(truncateChars(rest, maxCharsPerLine));
        return lines;
      }
    }
  }
  lines.push(truncateChars(current, maxCharsPerLine));
  return lines.slice(0, maxLines);
}

function pillPalette(view: BetPublicView): { text: string; bg: string; fg: string } {
  if (view.status === "settled") {
    const win = view.winningSide.toUpperCase();
    return view.winningSide === "yes"
      ? { text: `SETTLED · ${win} WON`, bg: "#0D9F6E", fg: "#FFFFFF" }
      : { text: `SETTLED · ${win} WON`, bg: "#E5484D", fg: "#FFFFFF" };
  }
  if (view.status === "refunded") {
    return { text: "REFUNDED", bg: "#0F172A", fg: "#FFFFFF" };
  }
  if (view.status === "locked") {
    return { text: "LOCKED IN", bg: "#FEF3C7", fg: "#B45309" };
  }
  if (view.status === "proposed" || view.status === "disputed") {
    return { text: "CHECKING RESULT", bg: "#FEF3C7", fg: "#B45309" };
  }
  return view.format === "duel"
    ? { text: "OPEN · 1-ON-1 MATCHUP", bg: "#CCFBF1", fg: "#0F766E" }
    : { text: "OPEN · GROUP POOL", bg: "#CCFBF1", fg: "#0F766E" };
}

function rasterizeSvgToPng(svg: string, width: number): Uint8Array<ArrayBuffer> {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: "Helvetica Neue",
    },
  });
  const rendered = resvg.render();
  const pngBytes = rendered.asPng();
  const out = new Uint8Array(new ArrayBuffer(pngBytes.byteLength));
  out.set(pngBytes);
  return out;
}

/** Builds clean 1200x630 daylight SVG markup for a single prediction card using the real HLO logo. */
export function buildBetOgSvg(view: BetPublicView, publicOrigin = DEFAULT_ORIGIN): string {
  const W = OG_CARD_WIDTH;
  const H = OG_CARD_HEIGHT;
  const host = publicOrigin.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const footerUrl = `${host}/predict/${view.betId}`;
  const clusterLabel = view.cluster === "devnet" ? "Solana Devnet" : "Solana";

  const yesTotal = BigInt(view.yesTotal || "0");
  const noTotal = BigInt(view.noTotal || "0");
  const totalPot = BigInt(view.totalPot || "0");
  const duelStake = BigInt(view.duelStake || "0");
  const yesPct = totalPot > 0n ? Math.max(0, Math.min(100, Number((yesTotal * 100n) / totalPot))) : 50;

  const yesLabel = `YES · ${fmtUsdExact(view.yesTotal)} (${view.yesCount})`;
  const noLabel = `NO · ${fmtUsdExact(view.noTotal)} (${view.noCount})`;

  const firstRef = view.referees[0] ? shortAddr(view.referees[0]) : "Locked";
  const badgeText =
    view.mode === "price"
      ? `Live Price · ${view.marketSymbol || "Market"}`
      : view.referees.length > 1
        ? `Trusted Referees (${view.referees.length}): ${firstRef}`
        : `Trusted Referee: ${firstRef}`;

  const pill = pillPalette(view);
  const pillWidth = Math.max(185, Math.min(340, pill.text.length * 11 + 52));
  const pillX = W - 64 - pillWidth;

  const isDuelWaiting = view.format === "duel" && view.status === "open" && !view.duelCounterparty;
  const opp = view.creatorSide === "yes" ? "NO" : "YES";

  let headline = view.title;
  let subTitle =
    view.format === "duel"
      ? `1-on-1 Matchup · ${fmtUsdExact(view.duelStake)} per side`
      : `Group Pool · ${view.yesCount + view.noCount} ${view.yesCount + view.noCount === 1 ? "player" : "players"}`;
  let potLabel = isDuelWaiting ? `BACK ${opp} TO LOCK` : "TOTAL POT";
  let potValue = isDuelWaiting
    ? `${fmtUsdExact(view.duelStake)} (${fmtUsdExact((duelStake * 2n).toString())} pot)`
    : fmtUsdExact(view.totalPot);
  let proofLine =
    view.mode === "price" && BigInt(view.targetPrice1e6 || "0") > 0n
      ? `Goal: ${view.marketSymbol} ${view.comparator === "gte" ? "at or above" : "below"} $${fmtPx(view.targetPrice1e6)} · Missed calls mine HLO`
      : "Winners split 98% automatically · Missed calls mine HLO";

  if (view.status === "settled") {
    const winUpper = view.winningSide.toUpperCase();
    potLabel = "FINAL RESULT";
    potValue = `${winUpper} won ${fmtUsdExact(view.totalPot)} pot`;
    subTitle =
      view.format === "duel"
        ? `1-on-1 Matchup · Settled on Solana · 98% to winner`
        : `Group Pool · ${view.yesCount + view.noCount} players · 98% to winners`;
    proofLine =
      view.mode === "price" && BigInt(view.settledPrice1e6 || "0") > 0n
        ? `Phoenix Price Snapshot: ${view.marketSymbol} $${fmtPx(view.settledPrice1e6)} (Goal ${view.comparator === "gte" ? "≥" : "<"} $${fmtPx(view.targetPrice1e6)}) · Missed calls mine HLO`
        : view.referees[0]
          ? `Confirmed via Trusted Referee (${shortAddr(view.referees[0])}) · Missed calls mine HLO`
          : "Settled on Solana · Winners split 98% · Missed calls mine HLO";
  } else if (view.status === "refunded") {
    potLabel = "STATUS";
    potValue = "99% returned to participants";
    subTitle = `Refunded · ${fmtUsdExact(view.totalPot)} total`;
    proofLine = "Unmatched or timed-out prediction · 99% refunded on Solana · 0 HLO emitted";
  }

  const headlineFont = headline.length > 40 ? 40 : 48;
  const maxHeadlineChars = headline.length > 40 ? 46 : 38;
  const headlineLines = wrapText(headline, maxHeadlineChars, 2);
  const headlineBaseY = 178;
  const headlineLineStep = headlineFont + 10;
  const subY = headlineBaseY + (headlineLines.length - 1) * headlineLineStep + 40;

  const boxY = Math.max(274, subY + 26);
  const halfW = 522;
  const rightX = 68 + halfW + 20;

  const barSectionY = boxY + 114;
  const barY = barSectionY + 14;
  const barW = W - 136;
  const barH = 18;
  const yesBarW = Math.round((barW * yesPct) / 100);
  const proofY = barY + 46;
  const footDivY = H - 86;

  const headlineSvg = headlineLines
    .map(
      (line, i) =>
        `<text x="68" y="${headlineBaseY + i * headlineLineStep}" fill="#0F172A" font-family="Helvetica Neue, Arial, sans-serif" font-size="${headlineFont}" font-weight="800">${escapeXml(line)}</text>`,
    )
    .join("");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<defs>` +
    canonicalHaloLogoDefs("hlo") +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#FFFFFF"/>` +
    `<stop offset="0.58" stop-color="#F4FCFB"/>` +
    `<stop offset="1" stop-color="#E8FAF8"/>` +
    `</linearGradient>` +
    `<radialGradient id="glow" cx="88%" cy="14%" r="36%">` +
    `<stop offset="0" stop-color="#0ABAB5" stop-opacity="0.16"/>` +
    `<stop offset="1" stop-color="#0ABAB5" stop-opacity="0"/>` +
    `</radialGradient>` +
    `<clipPath id="bar-clip"><rect x="68" y="${barY}" width="${barW}" height="${barH}" rx="9"/></clipPath>` +
    `</defs>` +
    `<rect width="${W}" height="${H}" fill="url(#bg)"/>` +
    `<rect width="${W}" height="${H}" fill="url(#glow)"/>` +
    `<rect x="28" y="26" width="${W - 56}" height="${H - 52}" rx="28" fill="#FFFFFF" stroke="#CBEFED" stroke-width="2"/>` +
    // Header: real HLO project logo + wordmark + tagline + status pill
    canonicalHaloLogoGroup("hlo", 66, 62, 48) +
    `<text x="128" y="96" fill="#0F172A" font-family="Helvetica Neue, Arial, sans-serif" font-size="30" font-weight="800">HLO</text>` +
    `<text x="204" y="95" fill="#64748B" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="600">·  Win the pot, or mine HLO.</text>` +
    `<rect x="${pillX}" y="64" width="${pillWidth}" height="44" rx="22" fill="${pill.bg}"/>` +
    `<text x="${pillX + pillWidth / 2}" y="92" text-anchor="middle" fill="${pill.fg}" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" font-weight="800">${escapeXml(pill.text)}</text>` +
    // Main question + subtitle
    headlineSvg +
    `<text x="68" y="${subY}" fill="#475569" font-family="Helvetica Neue, Arial, sans-serif" font-size="22" font-weight="600">${escapeXml(truncateChars(subTitle, 76))}</text>` +
    // Left summary box: Pot / Stake / Result
    `<rect x="68" y="${boxY}" width="${halfW}" height="86" rx="16" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1.5"/>` +
    `<text x="90" y="${boxY + 29}" fill="#64748B" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">${escapeXml(potLabel)}</text>` +
    `<text x="90" y="${boxY + 64}" fill="#0F172A" font-family="Menlo, Courier New, monospace" font-size="24" font-weight="700">${escapeXml(truncateChars(potValue, 30))}</text>` +
    // Right summary box: Settlement rule badge
    `<rect x="${rightX}" y="${boxY}" width="${halfW}" height="86" rx="16" fill="#F0FDFA" stroke="#99F6E4" stroke-width="1.5"/>` +
    `<text x="${rightX + 22}" y="${boxY + 29}" fill="#0F766E" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">SETTLEMENT</text>` +
    `<text x="${rightX + 22}" y="${boxY + 64}" fill="#0F172A" font-family="Helvetica Neue, Arial, sans-serif" font-size="21" font-weight="700">${escapeXml(truncateChars(badgeText, 36))}</text>` +
    // YES vs NO bar
    `<text x="68" y="${barSectionY}" fill="#067647" font-family="Menlo, Courier New, monospace" font-size="18" font-weight="700">${escapeXml(yesLabel)}</text>` +
    `<text x="${W - 68}" y="${barSectionY}" text-anchor="end" fill="#B42318" font-family="Menlo, Courier New, monospace" font-size="18" font-weight="700">${escapeXml(noLabel)}</text>` +
    `<rect x="68" y="${barY}" width="${barW}" height="${barH}" rx="9" fill="#E5484D"/>` +
    (yesBarW > 0
      ? `<rect x="68" y="${barY}" width="${yesBarW}" height="${barH}" fill="#0D9F6E" clip-path="url(#bar-clip)"/>`
      : "") +
    // Proof / status line
    `<text x="68" y="${proofY}" fill="#475569" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="600">${escapeXml(truncateChars(proofLine, 92))}</text>` +
    // Footer
    `<line x1="68" y1="${footDivY}" x2="${W - 68}" y2="${footDivY}" stroke="#E2E8F0" stroke-width="1.5"/>` +
    `<text x="68" y="${footDivY + 34}" fill="#09928E" font-family="Menlo, Courier New, monospace" font-size="20" font-weight="700">${escapeXml(footerUrl)}</text>` +
    `<text x="${W - 68}" y="${footDivY + 34}" text-anchor="end" fill="#64748B" font-family="Menlo, Courier New, monospace" font-size="16" font-weight="600">${escapeXml(clusterLabel)}</text>` +
    `</svg>`
  );
}

/** Rasterizes a 1200x630 PNG OG/Twitter card for a prediction using `@resvg/resvg-js`. */
export function renderBetOgPng(view: BetPublicView, publicOrigin = DEFAULT_ORIGIN): Uint8Array<ArrayBuffer> {
  return rasterizeSvgToPng(buildBetOgSvg(view, publicOrigin), OG_CARD_WIDTH);
}

/** Generates the 512x512 Blink icon PNG using the exact canonical HLO project logo. */
export function renderBlinkIconPng(): Uint8Array<ArrayBuffer> {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">` +
    `<defs>` +
    canonicalHaloLogoDefs("hlo") +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#FFFFFF"/>` +
    `<stop offset="1" stop-color="#E6FAF8"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect width="512" height="512" fill="url(#bg)"/>` +
    `<circle cx="256" cy="256" r="204" fill="#FFFFFF" stroke="#CBEFED" stroke-width="6"/>` +
    canonicalHaloLogoGroup("hlo", 72, 72, 368) +
    `</svg>`;
  return rasterizeSvgToPng(svg, 512);
}

/** Generates the 1200x630 default fallback OG/Twitter card PNG using the exact canonical HLO project logo. */
export function renderDefaultOgPng(publicOrigin = DEFAULT_ORIGIN): Uint8Array<ArrayBuffer> {
  const W = OG_CARD_WIDTH;
  const H = OG_CARD_HEIGHT;
  const host = publicOrigin.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<defs>` +
    canonicalHaloLogoDefs("hlo") +
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#FFFFFF"/>` +
    `<stop offset="0.58" stop-color="#F4FCFB"/>` +
    `<stop offset="1" stop-color="#E6FAF8"/>` +
    `</linearGradient>` +
    `<radialGradient id="glow" cx="85%" cy="18%" r="42%">` +
    `<stop offset="0" stop-color="#0ABAB5" stop-opacity="0.18"/>` +
    `<stop offset="1" stop-color="#0ABAB5" stop-opacity="0"/>` +
    `</radialGradient>` +
    `</defs>` +
    `<rect width="${W}" height="${H}" fill="url(#bg)"/>` +
    `<rect width="${W}" height="${H}" fill="url(#glow)"/>` +
    `<rect x="28" y="26" width="${W - 56}" height="${H - 52}" rx="28" fill="#FFFFFF" stroke="#CBEFED" stroke-width="2"/>` +
    canonicalHaloLogoGroup("hlo", 80, 128, 128) +
    `<text x="236" y="182" fill="#0F172A" font-family="Helvetica Neue, Arial, sans-serif" font-size="60" font-weight="800">HLO</text>` +
    `<rect x="386" y="138" width="224" height="44" rx="22" fill="#CCFBF1"/>` +
    `<text x="498" y="166" text-anchor="middle" fill="#0F766E" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" font-weight="800">SOLANA PREDICTIONS</text>` +
    `<text x="236" y="236" fill="#475569" font-family="Helvetica Neue, Arial, sans-serif" font-size="26" font-weight="600">Social prediction markets for friends</text>` +
    `<text x="80" y="346" fill="#0F172A" font-family="Helvetica Neue, Arial, sans-serif" font-size="50" font-weight="800">Predict anything with friends.</text>` +
    `<text x="80" y="408" fill="#0F766E" font-family="Helvetica Neue, Arial, sans-serif" font-size="34" font-weight="700">Win the pot, or mine HLO.</text>` +
    `<rect x="80" y="454" width="184" height="46" rx="23" fill="#0D9F6E"/>` +
    `<text x="172" y="483" text-anchor="middle" fill="#FFFFFF" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="800">1-ON-1 MATCHUP</text>` +
    `<rect x="280" y="454" width="166" height="46" rx="23" fill="#0F172A"/>` +
    `<text x="363" y="483" text-anchor="middle" fill="#FFFFFF" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="800">GROUP POOL</text>` +
    `<rect x="462" y="454" width="286" height="46" rx="23" fill="#F0FDFA" stroke="#99F6E4" stroke-width="1.5"/>` +
    `<text x="605" y="483" text-anchor="middle" fill="#0F766E" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="700">LIVE PRICE OR REFEREE</text>` +
    `<line x1="80" y1="538" x2="${W - 80}" y2="538" stroke="#E2E8F0" stroke-width="1.5"/>` +
    `<text x="80" y="574" fill="#09928E" font-family="Menlo, Courier New, monospace" font-size="22" font-weight="700">${escapeXml(host)}</text>` +
    `<text x="${W - 80}" y="574" text-anchor="end" fill="#64748B" font-family="Menlo, Courier New, monospace" font-size="17" font-weight="600">Solana Devnet</text>` +
    `</svg>`;
  return rasterizeSvgToPng(svg, W);
}
