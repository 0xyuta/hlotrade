import { DEFAULT_P_MIN_MICRO_USDC, modelAEpochBounds } from "@hlo/calc";
import type { BetView } from "../bets/useBets";
import type { SolanaCluster } from "../config/validate";
import { fmtHlo, fmtPx, shortAddr } from "../ui/format";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 675;

export type CardKind = "challenge" | "result";
export type ResultPerspective = "winner" | "loser" | "neutral";

export interface CardRenderInput {
  bet: BetView;
  appOrigin: string;
  cluster: SolanaCluster;
  viewerAddress?: string | null;
  /** Optional known HLO mined for the loser view (atomic 9-decimal HLO). Falls back to exact Model A Smooth estimate. */
  minedHloUnits?: bigint | null;
  /** Optional live spot price of HLO in micro-USDC (6 decimals) used for Model A Smooth loser reward estimate. */
  spotPriceMicroUsdc?: bigint | null;
  /** Optional Solscan tx signature (e.g. create/join/settle receipt). Falls back to Bet account address. */
  txSig?: string | null;
}

export interface BetCardSpec {
  kind: CardKind;
  perspective: ResultPerspective;
  pillText: string;
  pillTone: "aqua" | "amber" | "yes" | "no" | "dark";
  headline: string;
  headlineColor: string;
  subTitle: string;
  potMetricLabel: string;
  potMetricValue: string;
  badgeText: string;
  yesPct: number;
  yesLabel: string;
  noLabel: string;
  proofLine: string;
  solscanShort: string;
  footerUrl: string;
  shareUrl: string;
  tweetText: string;
  clusterLabel: string;
}

function fmtUsdExact(microUsdc: bigint): string {
  const neg = microUsdc < 0n;
  const abs = neg ? -microUsdc : microUsdc;
  const whole = abs / 1_000_000n;
  const cents = Number((abs % 1_000_000n) / 10_000n);
  const wholeFmt = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const s = cents === 0 ? `$${wholeFmt}` : `$${wholeFmt}.${String(cents).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

function fmtUsdTwoDec(microUsdc: bigint): string {
  const abs = microUsdc < 0n ? -microUsdc : microUsdc;
  const whole = abs / 1_000_000n;
  const cents = Number((abs % 1_000_000n) / 10_000n);
  const wholeFmt = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${wholeFmt}.${String(cents).padStart(2, "0")}`;
}

function cleanHost(appOrigin: string): string {
  return appOrigin.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function formatSolscanShort(cluster: SolanaCluster, txSig?: string | null, pubkey?: string): string {
  const suffix = cluster === "devnet" ? "?cluster=devnet" : "";
  if (txSig) return `solscan.io/tx/${shortAddr(txSig)}${suffix}`;
  if (pubkey) return `solscan.io/account/${shortAddr(pubkey)}${suffix}`;
  return `solscan.io${suffix}`;
}

/**
 * Estimates a losing wallet's Model A Smooth HLO reward for a settled bet before epoch finalization,
 * using the exact on-chain formula `min(e_max, floor(0.50 * F * 10^9 / eff_p))` prorated by loser stake.
 */
export function estimateBetLoserHlo(
  bet: BetView,
  userStake: bigint,
  spotPriceMicroUsdc: bigint = DEFAULT_P_MIN_MICRO_USDC,
): bigint {
  const losingTotal = bet.winningSide === "yes" ? bet.noTotal : bet.yesTotal;
  if (losingTotal <= 0n || userStake <= 0n) return 0n;
  const fee = bet.feeCollected > 0n ? bet.feeCollected : (bet.totalPot * 2n) / 100n;
  if (fee <= 0n) return 0n;
  const userFeeShare = (fee * userStake) / losingTotal;
  const bounds = modelAEpochBounds(userFeeShare, spotPriceMicroUsdc);
  return bounds.eBound;
}

/** Pure, deterministic card specification builder used by both Canvas renderer and unit tests. */
export function buildCardSpec(input: CardRenderInput): BetCardSpec {
  const { bet, appOrigin, cluster, viewerAddress, txSig } = input;
  const origin = appOrigin.replace(/\/$/, "");
  const host = cleanHost(origin);
  const idStr = bet.betId.toString();
  const shareUrl = `${origin}/predict/${idStr}`;
  const footerUrl = `${host}/predict/${idStr}`;
  const clusterLabel = cluster === "devnet" ? "Solana Devnet" : "Solana";

  const yesPct = bet.totalPot > 0n ? Math.max(0, Math.min(100, Number((bet.yesTotal * 100n) / bet.totalPot))) : 50;
  const yesLabel = `YES · ${fmtUsdExact(bet.yesTotal)} (${bet.yesCount})`;
  const noLabel = `NO · ${fmtUsdExact(bet.noTotal)} (${bet.noCount})`;

  const firstRef = bet.referees[0] ? shortAddr(bet.referees[0]) : "Locked";
  const badgeText =
    bet.mode === "price"
      ? `Auto-Settled via Live Price · ${bet.marketSymbol || "Market"}`
      : bet.referees.length > 1
        ? `Trusted Referees (${bet.referees.length}): ${firstRef}`
        : `Trusted Referee: ${firstRef}`;

  const solscanShort = formatSolscanShort(cluster, txSig, bet.pubkey);
  const isResult = bet.status === "settled" || bet.status === "refunded";

  if (!isResult) {
    const opp = bet.creatorSide === "yes" ? "NO" : "YES";
    const isDuelWaiting = bet.format === "duel" && bet.status === "open" && !bet.duelCounterparty;
    const pillText =
      bet.status === "open"
        ? bet.format === "duel"
          ? "OPEN · 1-ON-1 MATCHUP"
          : "OPEN · GROUP POOL"
        : bet.status === "locked"
          ? "LOCKED IN"
          : "CHECKING RESULT";
    const pillTone = bet.status === "open" ? "aqua" : "amber";
    const potMetricLabel = isDuelWaiting ? `Back ${opp} to Lock` : "Total Pot";
    const potMetricValue = isDuelWaiting
      ? `${fmtUsdExact(bet.duelStake)} (${fmtUsdExact(bet.duelStake * 2n)} pot)`
      : fmtUsdExact(bet.totalPot);

    const proofLine =
      bet.mode === "price" && bet.targetPrice1e6 > 0n
        ? `Goal: ${bet.marketSymbol} ${bet.comparator === "gte" ? "at or above" : "below"} $${fmtPx(Number(bet.targetPrice1e6) / 1e6)}`
        : "Winners split 98% automatically · Missed calls mine HLO";

    const tweetText = isDuelWaiting
      ? `I backed ${bet.creatorSide.toUpperCase()} (${fmtUsdExact(bet.duelStake)}) on "${bet.title}". Back ${opp} here — win the pot, or mine HLO! ${shareUrl}`
      : `Join this prediction on HLO: "${bet.title}" (${fmtUsdExact(bet.totalPot)} pot). Win the pot, or mine HLO! ${shareUrl}`;

    return {
      kind: "challenge",
      perspective: "neutral",
      pillText,
      pillTone,
      headline: bet.title,
      headlineColor: "#0F172A",
      subTitle:
        bet.format === "duel"
          ? `1-on-1 Matchup · ${fmtUsdExact(bet.duelStake)} per side`
          : `Group Pool · ${bet.yesCount + bet.noCount} ${bet.yesCount + bet.noCount === 1 ? "player" : "players"}`,
      potMetricLabel,
      potMetricValue,
      badgeText,
      yesPct,
      yesLabel,
      noLabel,
      proofLine,
      solscanShort,
      footerUrl,
      shareUrl,
      tweetText,
      clusterLabel,
    };
  }

  // Settled or Refunded Result Card
  if (bet.status === "refunded") {
    return {
      kind: "result",
      perspective: "neutral",
      pillText: "REFUNDED",
      pillTone: "dark",
      headline: `Refunded (${fmtUsdExact(bet.totalPot)} pot)`,
      headlineColor: "#0F172A",
      subTitle: bet.title,
      potMetricLabel: "Status",
      potMetricValue: "99% returned to participants",
      badgeText,
      yesPct,
      yesLabel,
      noLabel,
      proofLine: "Unmatched / timed-out prediction · 99% refunded on Solana · 0 HLO emitted",
      solscanShort,
      footerUrl,
      shareUrl,
      tweetText: `"${bet.title}" was refunded (99% returned) on HLO. ${shareUrl}`,
      clusterLabel,
    };
  }

  const winUpper = bet.winningSide.toUpperCase();
  const viewerPos = viewerAddress ? bet.positions.find((p) => p.user === viewerAddress) ?? null : null;
  let perspective: ResultPerspective = "neutral";
  if (viewerPos && (bet.winningSide === "yes" || bet.winningSide === "no")) {
    perspective = viewerPos.side === bet.winningSide ? "winner" : "loser";
  }

  const proofLine =
    bet.mode === "price" && bet.settledPrice1e6 > 0n
      ? `Phoenix Price Snapshot: ${bet.marketSymbol} $${fmtPx(Number(bet.settledPrice1e6) / 1e6)} (Goal ${bet.comparator === "gte" ? "≥" : "<"} $${fmtPx(Number(bet.targetPrice1e6) / 1e6)})`
      : bet.mode === "price"
        ? `Auto-Settled via Phoenix Live Price (${bet.marketSymbol})`
        : bet.referees[0]
          ? `Confirmed via Trusted Referee (${shortAddr(bet.referees[0])})`
          : "Settled by participant confirmation on Solana";

  if (perspective === "winner" && viewerPos) {
    const winningSideTotal = bet.winningSide === "yes" ? bet.yesTotal : bet.noTotal;
    const payoutPool = bet.payoutPool > 0n ? bet.payoutPool : (bet.totalPot * 98n) / 100n;
    const grossPayout = winningSideTotal > 0n ? (payoutPool * viewerPos.amount) / winningSideTotal : payoutPool;
    const netGain = grossPayout > viewerPos.amount ? grossPayout - viewerPos.amount : grossPayout;
    const headline = `Won +${fmtUsdTwoDec(netGain)} on Solana`;
    return {
      kind: "result",
      perspective: "winner",
      pillText: `${winUpper} WON`,
      pillTone: "yes",
      headline,
      headlineColor: "#067647",
      subTitle: bet.title,
      potMetricLabel: "Your Payout",
      potMetricValue: `${fmtUsdTwoDec(grossPayout)} (${fmtUsdExact(bet.totalPot)} pot)`,
      badgeText,
      yesPct,
      yesLabel,
      noLabel,
      proofLine,
      solscanShort,
      footerUrl,
      shareUrl,
      tweetText: `${headline} on "${bet.title}"! Win the pot, or mine HLO on @hlotrade ${shareUrl}`,
      clusterLabel,
    };
  }

  if (perspective === "loser" && viewerPos) {
    const spot = input.spotPriceMicroUsdc && input.spotPriceMicroUsdc > 0n
      ? input.spotPriceMicroUsdc
      : DEFAULT_P_MIN_MICRO_USDC;
    const minedUnits =
      input.minedHloUnits !== undefined && input.minedHloUnits !== null
        ? input.minedHloUnits
        : estimateBetLoserHlo(bet, viewerPos.amount, spot);
    const headline = `Missed the call — mined ${fmtHlo(minedUnits, 2)} HLO + vault points`;
    return {
      kind: "result",
      perspective: "loser",
      pillText: "HLO REWARDS MINED",
      pillTone: "aqua",
      headline,
      headlineColor: "#0F766E",
      subTitle: bet.title,
      potMetricLabel: "Result",
      potMetricValue: `${winUpper} won ${fmtUsdExact(bet.totalPot)} pot`,
      badgeText,
      yesPct,
      yesLabel,
      noLabel,
      proofLine,
      solscanShort,
      footerUrl,
      shareUrl,
      tweetText: `Missed "${bet.title}", still mined ${fmtHlo(minedUnits, 2)} HLO + vault points on @hlotrade! Win the pot, or mine HLO. ${shareUrl}`,
      clusterLabel,
    };
  }

  // Neutral / spectator view
  const headline = `Settled: ${winUpper} Won (${fmtUsdExact(bet.totalPot)} pot)`;
  return {
    kind: "result",
    perspective: "neutral",
    pillText: `SETTLED · ${winUpper} WON`,
    pillTone: bet.winningSide === "yes" ? "yes" : "no",
    headline,
    headlineColor: "#0F172A",
    subTitle: bet.title,
    potMetricLabel: "Total Pot",
    potMetricValue: `${fmtUsdExact(bet.totalPot)} (98% paid · 2% fee)`,
    badgeText,
    yesPct,
    yesLabel,
    noLabel,
    proofLine,
    solscanShort,
    footerUrl,
    shareUrl,
    tweetText: `${headline} — "${bet.title}" on @hlotrade. Win the pot, or mine HLO! ${shareUrl}`,
    clusterLabel,
  };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(" ");
        let trimmed = rest;
        while (trimmed.length > 3 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(trimmed === rest ? rest : `${trimmed}…`);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

/** Exact canonical HLO brand mark from `app/public/halo.svg` & `app/src/ui/Logo.tsx` (geometry in 512x512). */
export const HALO_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
  '<defs>' +
  '<linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#061716"/><stop offset="1" stop-color="#0B2A28"/></linearGradient>' +
  '<linearGradient id="r" gradientUnits="userSpaceOnUse" x1="150" y1="410" x2="360" y2="100"><stop offset="0" stop-color="#0ABAB5"/><stop offset=".55" stop-color="#3FE6DF"/><stop offset="1" stop-color="#D9FFFD"/></linearGradient>' +
  '<mask id="m" maskUnits="userSpaceOnUse" x="-50" y="-50" width="612" height="612"><rect x="-50" y="-50" width="612" height="612" fill="white"/><ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="black"/></mask>' +
  '</defs>' +
  '<circle cx="256" cy="256" r="256" fill="url(#b)"/>' +
  '<line x1="162.7" y1="405.3" x2="349.3" y2="106.7" stroke="url(#r)" stroke-width="56" stroke-linecap="round" mask="url(#m)"/>' +
  '<ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="none" stroke="url(#r)" stroke-width="60"/>' +
  '</svg>';

export const HALO_LOGO_DATA_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(HALO_LOGO_SVG)}`;

let cachedLogoImg: HTMLImageElement | null = null;
let cachedLogoPromise: Promise<HTMLImageElement | null> | null = null;

/** Returns the already-loaded canonical HLO logo image if cached synchronously. */
export function getCachedHaloLogoImage(): HTMLImageElement | null {
  return cachedLogoImg;
}

/** Loads the canonical HLO SVG logo into an HTMLImageElement for crisp retina canvas drawing. */
export function loadHaloLogoImage(): Promise<HTMLImageElement | null> {
  if (cachedLogoImg) return Promise.resolve(cachedLogoImg);
  if (typeof Image === "undefined") return Promise.resolve(null);
  if (cachedLogoPromise) return cachedLogoPromise;

  cachedLogoPromise = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result) cachedLogoImg = result;
      else cachedLogoPromise = null;
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 1500);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.decoding = "sync";
    img.src = HALO_LOGO_DATA_URI;
    if (img.complete && img.naturalWidth > 0) {
      finish(img);
    }
  });
  return cachedLogoPromise;
}

function pillColors(tone: BetCardSpec["pillTone"]): { bg: string; fg: string } {
  switch (tone) {
    case "yes":
      return { bg: "#0D9F6E", fg: "#FFFFFF" };
    case "no":
      return { bg: "#E5484D", fg: "#FFFFFF" };
    case "amber":
      return { bg: "#FEF3C7", fg: "#B45309" };
    case "dark":
      return { bg: "#0F172A", fg: "#FFFFFF" };
    default:
      return { bg: "#CCFBF1", fg: "#0F766E" };
  }
}

/** Draws a retina-crisp 1200x675 daylight HLO Challenge or Result card onto a Canvas 2D context. */
export function drawBetCard(
  ctx: CanvasRenderingContext2D,
  spec: BetCardSpec,
  logoImg: HTMLImageElement | null = cachedLogoImg,
): void {
  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;
  const sans = '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const mono = '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

  // Soft daylight canvas gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#FFFFFF");
  bg.addColorStop(0.58, "#F4FCFB");
  bg.addColorStop(1, "#E8FAF8");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative aqua glow top-right
  const glow = ctx.createRadialGradient(W - 140, 90, 20, W - 140, 90, 360);
  glow.addColorStop(0, "rgba(10, 186, 181, 0.16)");
  glow.addColorStop(1, "rgba(10, 186, 181, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Outer white elevated card frame
  roundRectPath(ctx, 28, 28, W - 56, H - 56, 28);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "#CBEFED";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top Header: Canonical HLO project logo + wordmark + outcome pill
  if (logoImg && typeof ctx.drawImage === "function") {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
    ctx.drawImage(logoImg, 64, 68, 48, 48);
    ctx.restore();
  }
  ctx.fillStyle = "#0F172A";
  ctx.font = `800 30px ${sans}`;
  ctx.textBaseline = "middle";
  ctx.fillText("HLO", 124, 93);

  ctx.fillStyle = "#64748B";
  ctx.font = `600 18px ${sans}`;
  ctx.fillText("·  Win the pot, or mine HLO.", 198, 94);

  // Status Pill top-right
  const pc = pillColors(spec.pillTone);
  ctx.font = `800 17px ${sans}`;
  const pillW = Math.max(150, ctx.measureText(spec.pillText).width + 44);
  const pillX = W - 64 - pillW;
  roundRectPath(ctx, pillX, 68, pillW, 46, 23);
  ctx.fillStyle = pc.bg;
  ctx.fill();
  ctx.fillStyle = pc.fg;
  ctx.textAlign = "center";
  ctx.fillText(spec.pillText, pillX + pillW / 2, 92);
  ctx.textAlign = "left";

  // Main Headline
  ctx.fillStyle = spec.headlineColor;
  const headlineSize = spec.headline.length > 44 ? 42 : 50;
  ctx.font = `800 ${headlineSize}px ${sans}`;
  const headlineLines = wrapLines(ctx, spec.headline, W - 136, 2);
  let y = 178;
  for (const line of headlineLines) {
    ctx.fillText(line, 68, y);
    y += headlineSize + 10;
  }

  // Sub-title (format info on Challenge, bet title on Result)
  ctx.fillStyle = "#475569";
  ctx.font = `600 24px ${sans}`;
  const subLines = wrapLines(ctx, spec.subTitle, W - 136, 1);
  ctx.fillText(subLines[0], 68, y + 6);

  // Two summary pills side-by-side
  const boxY = Math.max(292, y + 40);
  const halfW = (W - 156) / 2;

  // Left box: Pot / Stake / Payout
  roundRectPath(ctx, 68, boxY, halfW, 92, 16);
  ctx.fillStyle = "#F8FAFC";
  ctx.fill();
  ctx.strokeStyle = "#E2E8F0";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#64748B";
  ctx.font = `600 16px ${sans}`;
  ctx.fillText(spec.potMetricLabel.toUpperCase(), 90, boxY + 28);
  ctx.fillStyle = "#0F172A";
  ctx.font = `700 25px ${mono}`;
  ctx.fillText(wrapLines(ctx, spec.potMetricValue, halfW - 44, 1)[0], 90, boxY + 62);

  // Right box: Settlement rule badge
  const rightX = 68 + halfW + 20;
  roundRectPath(ctx, rightX, boxY, halfW, 92, 16);
  ctx.fillStyle = "#F0FDFA";
  ctx.fill();
  ctx.strokeStyle = "#99F6E4";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#0F766E";
  ctx.font = `600 16px ${sans}`;
  ctx.fillText("SETTLEMENT", rightX + 22, boxY + 28);
  ctx.fillStyle = "#0F172A";
  ctx.font = `700 21px ${sans}`;
  ctx.fillText(wrapLines(ctx, spec.badgeText, halfW - 44, 1)[0], rightX + 22, boxY + 62);

  // YES vs NO split bar
  const barSectionY = boxY + 118;
  ctx.font = `700 19px ${mono}`;
  ctx.fillStyle = "#067647";
  ctx.fillText(spec.yesLabel, 68, barSectionY);

  ctx.fillStyle = "#B42318";
  ctx.textAlign = "right";
  ctx.fillText(spec.noLabel, W - 68, barSectionY);
  ctx.textAlign = "left";

  const barY = barSectionY + 18;
  const barW = W - 136;
  const barH = 18;
  roundRectPath(ctx, 68, barY, barW, barH, 9);
  ctx.fillStyle = "#E5484D";
  ctx.fill();

  const yesW = Math.round((barW * spec.yesPct) / 100);
  if (yesW > 0) {
    ctx.save();
    roundRectPath(ctx, 68, barY, barW, barH, 9);
    ctx.clip();
    ctx.fillStyle = "#0D9F6E";
    ctx.fillRect(68, barY, yesW, barH);
    ctx.restore();
  }

  // Proof / receipt line
  const proofY = barY + 46;
  ctx.fillStyle = "#475569";
  ctx.font = `600 18px ${sans}`;
  ctx.fillText(wrapLines(ctx, spec.proofLine, W - 136, 1)[0], 68, proofY);

  // Footer divider & URL + Solscan proof
  const footDivY = H - 102;
  ctx.strokeStyle = "#E2E8F0";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(68, footDivY);
  ctx.lineTo(W - 68, footDivY);
  ctx.stroke();

  ctx.fillStyle = "#09928E";
  ctx.font = `700 21px ${mono}`;
  ctx.fillText(spec.footerUrl, 68, footDivY + 34);

  ctx.fillStyle = "#64748B";
  ctx.font = `500 17px ${mono}`;
  ctx.textAlign = "right";
  ctx.fillText(
    spec.kind === "result" ? spec.solscanShort : spec.clusterLabel,
    W - 68,
    footDivY + 34,
  );
  ctx.textAlign = "left";
}

/** Renders the card to an offscreen 1200x675 HTML5 canvas (with real HLO logo) and exports a crisp PNG Blob. */
export async function renderBetCardPng(input: CardRenderInput): Promise<{ blob: Blob; spec: BetCardSpec }> {
  const [spec, logoImg] = await Promise.all([Promise.resolve(buildCardSpec(input)), loadHaloLogoImage()]);
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is not available in this browser.");
  drawBetCard(ctx, spec, logoImg);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Could not encode PNG image."));
    }, "image/png");
  });
  return { blob, spec };
}

/** Best-effort clipboard copy of the PNG card without falling back to a file download. */
export async function tryCopyBetCardToClipboard(input: CardRenderInput): Promise<boolean> {
  const ClipboardItemCtor = (globalThis as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }).ClipboardItem;
  if (!navigator.clipboard?.write || !ClipboardItemCtor) return false;
  try {
    const { blob } = await renderBetCardPng(input);
    await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

/** Downloads a 1200x675 PNG card directly to the user's device. */
export async function downloadBetCardPng(input: CardRenderInput): Promise<BetCardSpec> {
  const { blob, spec } = await renderBetCardPng(input);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = `hlo-prediction-${input.bet.betId.toString()}-${spec.kind}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return spec;
}

/** Copies the PNG card to the system clipboard, gracefully falling back to PNG download if unsupported. */
export async function copyBetCardImage(
  input: CardRenderInput,
): Promise<{ mode: "copied" | "downloaded"; spec: BetCardSpec }> {
  const { blob, spec } = await renderBetCardPng(input);
  const ClipboardItemCtor = (globalThis as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }).ClipboardItem;
  if (navigator.clipboard?.write && ClipboardItemCtor) {
    try {
      await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
      return { mode: "copied", spec };
    } catch {
      // Fall through to PNG download fallback
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = `hlo-prediction-${input.bet.betId.toString()}-${spec.kind}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { mode: "downloaded", spec };
}
