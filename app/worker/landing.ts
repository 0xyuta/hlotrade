import { DEFAULT_PUBLIC_ORIGIN } from "./actions.js";

const LANDING_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: https://app.hlotrade.xyz",
  "script-src https://static.cloudflareinsights.com",
  "connect-src 'self' https://cloudflareinsights.com",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Generates radial wireframe ribs between an inner and outer tilted ellipse for the geometric HLO Halo centerpiece. */
function buildHaloMeshRibs(): string {
  const cx = 480;
  const cy = 270;
  const rxOut = 320;
  const ryOut = 152;
  const rxIn = 186;
  const ryIn = 86;
  const segments = 36;
  const lines: string[] = [];

  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const x1 = (cx + rxIn * cos).toFixed(1);
    const y1 = (cy + ryIn * sin).toFixed(1);
    const x2 = (cx + rxOut * cos).toFixed(1);
    const y2 = (cy + ryOut * sin).toFixed(1);
    const major = i % 3 === 0;
    const opacity = major ? "0.34" : "0.14";
    const width = major ? "1.1" : "0.75";
    lines.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#2DD4BF" stroke-opacity="${opacity}" stroke-width="${width}"/>`,
    );
  }
  return lines.join("");
}

const HALO_MESH_RIBS = buildHaloMeshRibs();

/** Renders the ultra-minimal dark intro landing page for `https://hlotrade.xyz`. */
export function renderLandingHtml(appOrigin = DEFAULT_PUBLIC_ORIGIN): string {
  const app = appOrigin.replace(/\/$/, "");
  const ogImg = `${app}/og-default.png`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#06090C" />
    <link rel="icon" type="image/svg+xml" href="/halo.svg" />
    <title>HLO — Predict anything with friends</title>
    <meta name="description" content="Predict anything with friends on Solana. Win the pot, or mine HLO." />
    <meta property="og:site_name" content="HLO" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="https://hlotrade.xyz/" />
    <meta property="og:title" content="HLO — Predict anything with friends" />
    <meta property="og:description" content="Win the pot, or mine HLO on Solana." />
    <meta property="og:image" content="${ogImg}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="HLO — Predict anything with friends" />
    <meta name="twitter:description" content="Win the pot, or mine HLO on Solana." />
    <meta name="twitter:image" content="${ogImg}" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        height: 100%;
        background: #06090C;
        color: #F8FAFC;
        font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        -webkit-font-smoothing: antialiased;
        overflow-x: hidden;
      }
      .stage {
        position: relative;
        min-height: 100vh;
        min-height: 100dvh;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        isolation: isolate;
        overflow: hidden;
        background:
          radial-gradient(64% 52% at 50% 42%, rgba(14, 165, 164, 0.14) 0%, rgba(14, 165, 164, 0.04) 44%, rgba(6, 9, 12, 0) 76%),
          #06090C;
      }
      .nav {
        position: relative;
        z-index: 3;
        width: 100%;
        max-width: 1200px;
        margin: 0 auto;
        padding: 22px 28px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        text-decoration: none;
        color: #F8FAFC;
        font-weight: 800;
        font-size: 19px;
        letter-spacing: -0.03em;
      }
      .brand svg { display: block; flex: none; }
      .links {
        display: flex;
        align-items: center;
        gap: 26px;
      }
      .links a {
        color: #94A3B8;
        text-decoration: none;
        font-size: 14.5px;
        font-weight: 600;
        letter-spacing: -0.01em;
        transition: color 0.16s ease;
      }
      .links a:hover { color: #F8FAFC; }

      .halo-bg {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: grid;
        place-items: center;
        pointer-events: none;
        padding-bottom: 6vh;
      }
      .halo-svg {
        width: min(920px, 96vw);
        height: auto;
        opacity: 0.92;
        filter: drop-shadow(0 0 42px rgba(45, 212, 191, 0.16));
        animation: haloPulse 9s ease-in-out infinite;
      }
      @keyframes haloPulse {
        0%, 100% { transform: scale(1) translateY(0); opacity: 0.90; }
        50% { transform: scale(1.018) translateY(-4px); opacity: 1; }
      }

      .hero {
        position: relative;
        z-index: 2;
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 14vh 24px 8vh;
      }
      .headline {
        margin: 0;
        font-size: clamp(42px, 6.8vw, 76px);
        line-height: 1.04;
        font-weight: 800;
        letter-spacing: -0.042em;
        color: #F8FAFC;
        text-shadow: 0 8px 36px rgba(6, 9, 12, 0.85);
      }
      .sub {
        margin: 18px 0 0;
        font-size: clamp(15.5px, 1.9vw, 18.5px);
        line-height: 1.5;
        font-weight: 500;
        color: #94A3B8;
        letter-spacing: -0.01em;
      }
      .cta-row {
        margin-top: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-wrap: wrap;
        gap: 20px;
      }
      .cta-primary {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 13px 28px;
        border-radius: 999px;
        background: #FFFFFF;
        color: #06090C;
        font-size: 15px;
        font-weight: 700;
        letter-spacing: -0.01em;
        text-decoration: none;
        box-shadow: 0 10px 30px rgba(45, 212, 191, 0.16);
        transition: transform 0.14s ease, background 0.15s ease, box-shadow 0.15s ease;
      }
      .cta-primary:hover {
        background: #E2FFFD;
        transform: translateY(-1px);
        box-shadow: 0 14px 36px rgba(45, 212, 191, 0.28);
      }
      .cta-secondary {
        color: #CBD5E1;
        text-decoration: none;
        font-size: 15px;
        font-weight: 600;
        letter-spacing: -0.01em;
        padding: 10px 6px;
        transition: color 0.15s ease;
      }
      .cta-secondary:hover { color: #2DD4BF; }

      .foot-spacer {
        height: 28px;
        flex: none;
      }

      @media (prefers-reduced-motion: reduce) {
        .halo-svg { animation: none; }
      }
      @media (max-width: 640px) {
        .nav { padding: 18px 18px; }
        .links { gap: 16px; }
        .links a { font-size: 13.5px; }
        .halo-bg { padding-bottom: 14vh; }
        .halo-svg { width: 118vw; max-width: none; }
        .hero { padding: 10vh 20px 6vh; }
        .cta-row { margin-top: 26px; gap: 16px; }
        .cta-primary { padding: 13px 24px; }
      }
    </style>
  </head>
  <body>
    <div class="stage">
      <header class="nav">
        <a class="brand" href="https://hlotrade.xyz/" aria-label="HLO">
          <svg width="28" height="28" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id="l-bg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#061716" />
                <stop offset="1" stop-color="#0B2A28" />
              </linearGradient>
              <linearGradient id="l-ring" gradientUnits="userSpaceOnUse" x1="150" y1="410" x2="360" y2="100">
                <stop offset="0" stop-color="#0ABAB5" />
                <stop offset=".55" stop-color="#3FE6DF" />
                <stop offset="1" stop-color="#D9FFFD" />
              </linearGradient>
              <mask id="l-cut" maskUnits="userSpaceOnUse" x="-50" y="-50" width="612" height="612">
                <rect x="-50" y="-50" width="612" height="612" fill="white" />
                <ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="black" />
              </mask>
            </defs>
            <circle cx="256" cy="256" r="256" fill="url(#l-bg)" />
            <line x1="162.7" y1="405.3" x2="349.3" y2="106.7" stroke="url(#l-ring)" stroke-width="56" stroke-linecap="round" mask="url(#l-cut)" />
            <ellipse cx="256" cy="256" rx="126" ry="68" transform="rotate(-14 256 256)" fill="none" stroke="url(#l-ring)" stroke-width="60" />
          </svg>
          <span>HLO</span>
        </a>
        <nav class="links" aria-label="Primary">
          <a href="${app}">Predict</a>
          <a href="${app}/rewards">Rewards</a>
          <a href="${app}/explore">Explore</a>
        </nav>
      </header>

      <div class="halo-bg" aria-hidden="true">
        <svg class="halo-svg" viewBox="0 0 960 540" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="wire-grad" x1="160" y1="460" x2="800" y2="80" gradientUnits="userSpaceOnUse">
              <stop offset="0" stop-color="#0EA5A4" stop-opacity="0.30" />
              <stop offset="0.5" stop-color="#2DD4BF" stop-opacity="0.88" />
              <stop offset="1" stop-color="#99F6E4" stop-opacity="0.45" />
            </linearGradient>
            <linearGradient id="beam-grad" x1="340" y1="490" x2="620" y2="50" gradientUnits="userSpaceOnUse">
              <stop offset="0" stop-color="#0EA5A4" stop-opacity="0.10" />
              <stop offset="0.5" stop-color="#2DD4BF" stop-opacity="0.65" />
              <stop offset="1" stop-color="#CCFBF1" stop-opacity="0.18" />
            </linearGradient>
            <radialGradient id="core-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0" stop-color="#2DD4BF" stop-opacity="0.18" />
              <stop offset="0.65" stop-color="#0EA5A4" stop-opacity="0.05" />
              <stop offset="1" stop-color="#06090C" stop-opacity="0" />
            </radialGradient>
            <mask id="beam-cut" maskUnits="userSpaceOnUse" x="0" y="0" width="960" height="540">
              <rect x="0" y="0" width="960" height="540" fill="white" />
              <ellipse cx="480" cy="270" rx="260" ry="122" transform="rotate(-14 480 270)" fill="black" />
            </mask>
          </defs>

          <!-- Atmospheric aqua glow -->
          <ellipse cx="480" cy="270" rx="390" ry="210" fill="url(#core-glow)" />

          <!-- Subtle outer orbital wireframe guide -->
          <ellipse cx="480" cy="270" rx="408" ry="194" transform="rotate(-14 480 270)" stroke="#0EA5A4" stroke-opacity="0.12" stroke-width="1" stroke-dasharray="3 9" />

          <!-- Canonical HLO diagonal axis wireframe beam (cut cleanly through center) -->
          <g mask="url(#beam-cut)">
            <line x1="348" y1="492" x2="612" y2="48" stroke="url(#beam-grad)" stroke-width="2.2" stroke-linecap="round" />
            <line x1="326" y1="478" x2="590" y2="34" stroke="#2DD4BF" stroke-opacity="0.28" stroke-width="1" stroke-linecap="round" />
            <line x1="370" y1="506" x2="634" y2="62" stroke="#2DD4BF" stroke-opacity="0.28" stroke-width="1" stroke-linecap="round" />
          </g>

          <!-- Geometric wireframe HLO Halo torus -->
          <g transform="rotate(-14 480 270)">
            ${HALO_MESH_RIBS}
            <ellipse cx="480" cy="270" rx="320" ry="152" stroke="url(#wire-grad)" stroke-width="1.6" />
            <ellipse cx="480" cy="270" rx="286" ry="136" stroke="#2DD4BF" stroke-opacity="0.24" stroke-width="0.9" />
            <ellipse cx="480" cy="270" rx="253" ry="120" stroke="#2DD4BF" stroke-opacity="0.46" stroke-width="1.25" />
            <ellipse cx="480" cy="270" rx="220" ry="103" stroke="#0EA5A4" stroke-opacity="0.26" stroke-width="0.9" />
            <ellipse cx="480" cy="270" rx="186" ry="86" stroke="url(#wire-grad)" stroke-width="1.5" />
          </g>
        </svg>
      </div>

      <main class="hero">
        <h1 class="headline">Predict anything<br />with friends.</h1>
        <p class="sub">Win the pot, or mine HLO on Solana.</p>
        <div class="cta-row">
          <a class="cta-primary" href="${app}">Start predicting</a>
          <a class="cta-secondary" href="${app}/about">Learn more</a>
        </div>
      </main>

      <div class="foot-spacer" aria-hidden="true"></div>
    </div>
  </body>
</html>`;
}

/** Builds a Response serving the ultra-minimal intro landing HTML with strict CSP & no-cache headers. */
export function landingHtmlResponse(appOrigin = DEFAULT_PUBLIC_ORIGIN, isHead = false): Response {
  const html = renderLandingHtml(appOrigin);
  return new Response(isHead ? null : html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "content-security-policy": LANDING_CSP,
    },
  });
}
