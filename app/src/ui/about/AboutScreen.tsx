import {
  DEFAULT_P_MIN_MICRO_USDC,
  HLO_DECIMALS,
  MAX_EPOCH_EMISSION,
  MAX_EPOCH_VAULT_ADD,
  MAX_SUPPLY,
  POOL_RESERVE,
} from "@hlo/calc";
import { useEffect, useState } from "react";
import { useConfig } from "../../config/context";
import { fetchLatestFile, type LatestFile } from "../../rewards/files";
import {
  fetchHloOnChainState,
  solscanUrl,
  type HloOnChainState,
} from "../../solana/hloProgram";
import { fmtHlo } from "../format";

export type AboutChapterId = "overview" | "predictions" | "mining" | "vault" | "buybacks";

interface ChapterMeta {
  id: AboutChapterId;
  num: string;
  label: string;
}

export const ABOUT_CHAPTERS: readonly ChapterMeta[] = [
  { id: "overview", num: "01", label: "Overview" },
  { id: "predictions", num: "02", label: "Predictions" },
  { id: "mining", num: "03", label: "Mining HLO" },
  { id: "vault", num: "04", label: "The Vault" },
  { id: "buybacks", num: "05", label: "Buybacks & Staking" },
];

export function AboutScreen() {
  const cfg = useConfig();
  const [chapter, setChapter] = useState<AboutChapterId>("overview");
  const [chain, setChain] = useState<HloOnChainState | null>(null);
  const [latest, setLatest] = useState<LatestFile | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      fetchHloOnChainState({
        rpcUrl: cfg.solanaRpc,
        programId: cfg.programId,
        hloMint: cfg.hloMint,
        usdcMint: cfg.usdcMint,
      }).catch(() => null),
      fetchLatestFile(cfg.rewardsBase).catch(() => null),
    ]).then(([chainRes, latestRes]) => {
      if (!alive) return;
      if (chainRes) setChain(chainRes);
      if (latestRes) setLatest(latestRes);
    });
    return () => {
      alive = false;
    };
  }, [cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint, cfg.rewardsBase]);

  function copyAddr(label: string, val: string) {
    void navigator.clipboard?.writeText(val);
    setCopied(label);
    setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 1500);
  }

  const c = chain?.config ?? null;
  const supply = chain?.mintSupply ?? 0n;
  const vaultBalance = latest ? BigInt(latest.vault.amount) : 0n;
  const pMinDisplay = `$${(Number(c?.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC) / 1_000_000).toFixed(2)}`;
  const activeIdx = ABOUT_CHAPTERS.findIndex((ch) => ch.id === chapter);
  const prevChapter = activeIdx > 0 ? ABOUT_CHAPTERS[activeIdx - 1] : null;
  const nextChapter = activeIdx < ABOUT_CHAPTERS.length - 1 ? ABOUT_CHAPTERS[activeIdx + 1] : null;

  const addresses: { name: string; addr: string; kind: "token" | "account" }[] = [
    { name: "HLO SPL Mint", addr: cfg.hloMint, kind: "token" },
    { name: "HLO Program", addr: cfg.programId, kind: "account" },
    { name: "Escrow Program", addr: cfg.betsProgramId, kind: "account" },
    ...(chain
      ? [
          { name: "Global Config", addr: chain.configPda, kind: "account" as const },
          { name: "Stake Vault", addr: chain.stakeVaultPda, kind: "account" as const },
          { name: "Reward Vault", addr: chain.rewardVaultPda, kind: "account" as const },
        ]
      : []),
    ...(cfg.raydiumPool ? [{ name: "Raydium Pool", addr: cfg.raydiumPool.poolState, kind: "account" as const }] : []),
    { name: cfg.cluster === "devnet" ? "Devnet USDC" : "USDC Mint", addr: cfg.usdcMint, kind: "token" },
  ];

  const liveCountersCard = (
    <section className="card about-live-card" aria-label="Live On-Chain Counters">
      <div className="row between wrap" style={{ marginBottom: 10 }}>
        <h3 className="card-h" style={{ margin: 0 }}>Live On-Chain Counters</h3>
        <span className="pill pill-plain">{cfg.cluster === "devnet" ? "Solana Devnet" : "Solana Mainnet"}</span>
      </div>
      <div className="about-metrics-4">
        <div className="about-metric">
          <span className="muted small">Circulating Supply</span>
          <strong>{chain?.initialized ? `${fmtHlo(supply, 2)} HLO` : "Loading…"}</strong>
        </div>
        <div className="about-metric">
          <span className="muted small">Total Burned</span>
          <strong className="up">{c ? `${fmtHlo(c.totalBurned, 4)} HLO` : "0.0000 HLO"}</strong>
        </div>
        <div className="about-metric">
          <span className="muted small">Vault Balance</span>
          <strong>{fmtHlo(vaultBalance, 4)} HLO</strong>
        </div>
        <div className="about-metric">
          <span className="muted small">Total Staked</span>
          <strong>{c ? `${fmtHlo(c.totalStaked, 2)} HLO` : "0.00 HLO"}</strong>
        </div>
      </div>

      <details className="proof-inline" style={{ marginTop: 12 }}>
        <summary className="proof-inline-summary">On-Chain Accounts &amp; Solscan Links</summary>
        <div className="proof-inline-body">
          <div className="contracts">
            {addresses.map((a) => (
              <div className="contract-row" key={a.name}>
                <span className="contract-name">{a.name}</span>
                <span className="contract-addr">{a.addr}</span>
                <div className="row">
                  <button type="button" className="btn small" onClick={() => copyAddr(a.name, a.addr)}>
                    {copied === a.name ? "Copied" : "Copy"}
                  </button>
                  <a className="btn small" href={solscanUrl(cfg.cluster, a.kind, a.addr)} target="_blank" rel="noreferrer">
                    Solscan
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      </details>
    </section>
  );

  return (
    <div className="about-layout">
      {/* Desktop Chapter Sidebar & Mobile Switcher */}
      <aside className="about-sidebar" aria-label="Guide chapters">
        <div className="about-sidebar-head">Guide</div>
        <nav className="about-nav">
          {ABOUT_CHAPTERS.map((ch) => (
            <button
              key={ch.id}
              type="button"
              className={`about-nav-btn ${chapter === ch.id ? "on" : ""}`}
              aria-current={chapter === ch.id ? "page" : undefined}
              onClick={() => setChapter(ch.id)}
            >
              <span className="about-nav-num">{ch.num}</span>
              <span>{ch.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      {/* Main Reading Column */}
      <div className="about-content">
        <article className="card about-article">
          {chapter === "overview" && (
            <>
              <span className="about-kicker">01 · Overview</span>
              <h1 className="about-h1">Predict anything with friends. Win the pot, or mine HLO.</h1>
              <p className="about-lead">
                HLO is a social prediction app on Solana. Create a YES/NO matchup in seconds, share a link, and lock
                USDC directly in an on-chain escrow program.
              </p>
              <p>
                When a prediction finishes, winners automatically split <strong>98%</strong> of the USDC pot. If your
                call misses, you do not walk away empty-handed — missed calls mine <strong>HLO</strong> rewards and earn
                points toward <strong>the vault</strong>.
              </p>

              <div className="about-key-grid">
                <div className="about-key-box">
                  <span className="muted small">Winner Payout</span>
                  <strong>98% of pot</strong>
                  <span className="muted small">2% flat fee on settled predictions</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">HLO Hard Cap</span>
                  <strong>{fmtHlo(MAX_SUPPLY, 0)} HLO</strong>
                  <span className="muted small">Net-deflationary via hourly buybacks</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">The Vault</span>
                  <strong>1 in {cfg.popOdds} epochs</strong>
                  <span className="muted small">Checked against Solana blockhashes</span>
                </div>
              </div>

              <h2 className="about-h2">Two clean flows, zero mixing</h2>
              <p>
                HLO keeps fee buybacks and token emissions strictly separate. The 2% fee from settled predictions funds
                hourly HLO buybacks and permanent burns, while newly minted HLO goes exclusively to missed calls and the
                vault.
              </p>
            </>
          )}

          {chapter === "predictions" && (
            <>
              <span className="about-kicker">02 · Predictions</span>
              <h1 className="about-h1">1-on-1 matchups, group pools, and trustless settlement</h1>
              <p className="about-lead">
                Pick the format that fits your group chat, then choose whether the result settles from a live market
                price or a trusted referee.
              </p>

              <h2 className="about-h2">1-on-1 Matchups vs. Group Pools</h2>
              <p>
                A <strong>1-on-1 Matchup</strong> locks a fixed stake per side. You pick YES or NO, send the link, and
                the first friend to back the other side locks the matchup.
              </p>
              <p>
                A <strong>Group Pool</strong> lets any number of wallets join YES or NO with any stake from $1 up until
                the entry cutoff. Winning wallets split 98% of the combined pot proportional to their stake.
              </p>

              <h2 className="about-h2">Auto-Settled Live Prices (115 feeds)</h2>
              <p>
                Live Price predictions cover 115 real-time markets across crypto, equities, commodities, FX, and
                pre-IPO assets. When the timer ends, the settlement worker posts the live market price snapshot on
                Solana and unlocks payouts automatically.
              </p>

              <h2 className="about-h2">Friend Predictions, Referees &amp; Silence-Forfeit</h2>
              <p>
                For everyday calls — sports, launches, or group-chat debates — pick 1 or 3 trusted referees at creation.
                After the end time, either side can propose the outcome. If the other side stays silent past the forfeit
                window, <strong>silence-forfeit protection</strong> finalizes the proposed result automatically. If
                disputed, the chosen referees cast the deciding vote (1-of-1 or 2-of-3).
              </p>

              <h2 className="about-h2">1% Unmatched Refunds</h2>
              <p>
                If nobody takes the opposite side before lock time, or if referees time out, anyone can trigger a
                permissionless refund returning <strong>99%</strong> of escrowed USDC. The <strong>1%</strong> refund
                fee goes strictly to protocol ops and mines <strong>0 HLO</strong> so self-refunds can never farm
                rewards.
              </p>
            </>
          )}

          {chapter === "mining" && (
            <>
              <span className="about-kicker">03 · Mining HLO</span>
              <h1 className="about-h1">Only missed calls mine HLO</h1>
              <p className="about-lead">
                Winners already take 98% of the USDC pot. Directing newly minted HLO strictly to missed calls rewards
                active participation without subsidizing wash trading.
              </p>

              <div className="about-key-grid">
                <div className="about-key-box">
                  <span className="muted small">Max Supply</span>
                  <strong>{fmtHlo(MAX_SUPPLY, 0)} HLO</strong>
                  <span className="muted small">{HLO_DECIMALS} decimals · {fmtHlo(POOL_RESERVE, 0)} initial seed</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Hourly Mining Cap</span>
                  <strong>{fmtHlo(MAX_EPOCH_EMISSION, 1)} HLO/hr</strong>
                  <span className="muted small">1,500 HLO/day ceiling</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Price Floor (P_min)</span>
                  <strong>{pMinDisplay}</strong>
                  <span className="muted small">Bounds minting at low prices</span>
                </div>
              </div>

              <h2 className="about-h2">Model A Smooth Hourly Emissions</h2>
              <p>
                Each completed epoch settles a SHA-256 Merkle root on Solana. Emissions scale smoothly with the 2%
                settled fees collected in that epoch — bounded by the hourly cap of{" "}
                <strong>{fmtHlo(MAX_EPOCH_EMISSION, 1)} HLO/hr</strong> (1,500 HLO/day) and anchored by the{" "}
                <strong>{pMinDisplay}</strong> price floor. Quiet epochs with zero settled predictions mint{" "}
                <strong>0 HLO</strong>.
              </p>

              <h2 className="about-h2">90% Instant / 10% Refining Claims</h2>
              <p>
                You can claim mined HLO any time on the Rewards tab. Your browser verifies your SHA-256 Merkle proof
                against the on-chain root before signing. Claiming mints <strong>90%</strong> directly to your wallet
                and routes <strong>10%</strong> into refining, which redistributes to remaining unclaimed holders.
              </p>
            </>
          )}

          {chapter === "vault" && (
            <>
              <span className="about-kicker">04 · The Vault</span>
              <h1 className="about-h1">Accumulating rewards that pop on-chain</h1>
              <p className="about-lead">
                Alongside direct missed-call mining, every active epoch adds a bonus slice to the vault that builds up
                until the vault pops.
              </p>

              <div className="about-key-grid">
                <div className="about-key-box">
                  <span className="muted small">Vault Fill Rate</span>
                  <strong>+10% / epoch</strong>
                  <span className="muted small">Up to {fmtHlo(MAX_EPOCH_VAULT_ADD, 2)} HLO/hr</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Pop Odds</span>
                  <strong>1 in {cfg.popOdds}</strong>
                  <span className="muted small">Checked on active epochs only</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Refund Points</span>
                  <strong>0 points</strong>
                  <span className="muted small">Only settled missed calls count</span>
                </div>
              </div>

              <h2 className="about-h2">How the Vault Fills</h2>
              <p>
                Every active epoch adds 10% of hourly emissions — up to{" "}
                <strong>{fmtHlo(MAX_EPOCH_VAULT_ADD, 2)} HLO/hr</strong> — into the vault. Every missed call on a
                settled prediction earns vault points proportional to its settled fee weight. Refunded predictions earn
                0 vault points.
              </p>

              <h2 className="about-h2">How the Vault Pops</h2>
              <p>
                At the end of each active epoch, the worker derives a verifiable roll from a live Solana blockhash with{" "}
                <strong>1 in {cfg.popOdds}</strong> odds. Quiet epochs never roll. When the vault pops,{" "}
                <strong>90%</strong> of the vault balance distributes across everyone holding vault points since the
                last pop, and 10% remains to seed the next cycle.
              </p>
            </>
          )}

          {chapter === "buybacks" && (
            <>
              <span className="about-kicker">05 · Buybacks &amp; Staking</span>
              <h1 className="about-h1">Hourly buyback burns and no-lock staking</h1>
              <p className="about-lead">
                Bucket 1 (the 2% fee on settled predictions) is completely separate from minting. Fees sweep on an
                hourly cron — never mid-settlement — to prevent sandwich attacks.
              </p>

              <div className="about-key-grid">
                <div className="about-key-box">
                  <span className="muted small">Fee Allocation</span>
                  <strong>90% Buyback</strong>
                  <span className="muted small">10% to protocol treasury / ops</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Bought-Back HLO</span>
                  <strong>90% Burned</strong>
                  <span className="muted small">Permanently removed from supply</span>
                </div>
                <div className="about-key-box">
                  <span className="muted small">Staking Share</span>
                  <strong>10% · 24h drip</strong>
                  <span className="muted small">No lock — unstake anytime</span>
                </div>
              </div>

              <h2 className="about-h2">Hourly Buyback Cron</h2>
              <p>
                Once per hour, accumulated settled-prediction fees split cleanly: <strong>10%</strong> goes to treasury
                and operations, and <strong>90%</strong> swaps into HLO on the Solana liquidity pool.
              </p>
              <p>
                Of the HLO bought back, <strong>90%</strong> is permanently burned (re-opening supply room under the
                5,000,000 cap) and <strong>10%</strong> enters the staking reward vault.
              </p>

              <h2 className="about-h2">No-Lock Staking &amp; Net-Deflationary Math</h2>
              <p>
                Staked HLO has zero lockup — stake or unstake any amount whenever you like. Buyback rewards sent to the
                staking vault drip smoothly over 24 hours across active stakers.
              </p>
              <p>
                Because hourly burns (<code>0.81 × F / P</code>) strictly outpace maximum hourly minting (
                <code>0.55 × F / max(P, {pMinDisplay})</code>), HLO remains structurally net-deflationary whenever
                predictions settle.
              </p>
            </>
          )}

          <div className="about-pager">
            {prevChapter ? (
              <button type="button" className="btn small" onClick={() => setChapter(prevChapter.id)}>
                ← {prevChapter.label}
              </button>
            ) : (
              <span />
            )}
            {nextChapter && (
              <button type="button" className="btn small primary" onClick={() => setChapter(nextChapter.id)}>
                {nextChapter.label} →
              </button>
            )}
          </div>
        </article>

        {(chapter === "overview" || chapter === "buybacks") && liveCountersCard}
      </div>
    </div>
  );
}
