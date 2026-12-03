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

export function TokenomicsScreen() {
  const cfg = useConfig();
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

  const c = chain?.config;
  const supply = chain?.mintSupply ?? 0n;
  const vaultBalance = latest ? BigInt(latest.vault.amount) : 0n;
  const pMinDisplay = `$${(Number(c?.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC) / 1_000_000).toFixed(2)}`;
  const epochLabel = c && c.epochSeconds === 300n ? "5-min Devnet demo / 1-hour production" : "1-hour epoch";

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

  return (
    <>
      <section className="card">
        <div className="row between wrap" style={{ marginBottom: 6 }}>
          <h2 className="card-h" style={{ margin: 0 }}>HLO Tokenomics (Solana)</h2>
          <span className="pill pill-brand">Model A Smooth · Net-Deflationary</span>
        </div>
        <p className="card-sub">
          Win the pot, or mine HLO when your call misses. Hard capped at {fmtHlo(MAX_SUPPLY, 0)} HLO ({HLO_DECIMALS} decimals) with two clean, separate flows: 2% settled prediction fees fund hourly buyback-burns, while newly minted HLO goes strictly to missed calls and the vault.
        </p>

        <div className="token-ca">
          <span className="muted small">HLO Mint</span>
          <span className="token-ca-addr">{cfg.hloMint}</span>
          <div className="token-ca-actions">
            <button type="button" className="btn small" onClick={() => copyAddr("mint", cfg.hloMint)}>
              {copied === "mint" ? "Copied" : "Copy"}
            </button>
            <a className="btn small" href={solscanUrl(cfg.cluster, "token", cfg.hloMint)} target="_blank" rel="noreferrer">
              Solscan
            </a>
          </div>
        </div>

        {/* Two Separate Buckets */}
        <div className="bucket-grid">
          <div className="bucket-card">
            <div className="row between wrap" style={{ marginBottom: 6 }}>
              <span className="pill pill-good">Bucket 1 · Settled Fees</span>
              <span className="muted small">Hourly Cron (zero instant buyback)</span>
            </div>
            <h3 className="card-h" style={{ margin: "4px 0 8px" }}>2% Settled Prediction Fees → Buyback &amp; Burn</h3>
            <p className="muted small" style={{ margin: "0 0 10px" }}>
              Every finished prediction takes a flat 2% fee (winners split 98%). Fees sweep on an hourly cron — never mid-settlement — to prevent sandwich attacks.
            </p>
            <div className="stat">
              <span className="k">Treasury / ops</span>
              <span className="v">10% of 2% fee</span>
            </div>
            <div className="stat">
              <span className="k">Hourly HLO buyback</span>
              <span className="v up">90% of 2% fee</span>
            </div>
            <div className="stat">
              <span className="k">Of bought-back HLO</span>
              <span className="v">90% permanently burned · 10% stakers (24h drip)</span>
            </div>
            <p className="note" style={{ margin: "10px 0 0" }}>
              <strong>1% unmatched refunds</strong> go strictly to ops and earn <strong>0 HLO</strong> (no wash-farming).
            </p>
          </div>

          <div className="bucket-card">
            <div className="row between wrap" style={{ marginBottom: 6 }}>
              <span className="pill pill-brand">Bucket 2 · New Emissions</span>
              <span className="muted small">{epochLabel}</span>
            </div>
            <h3 className="card-h" style={{ margin: "4px 0 8px" }}>Newly Minted HLO → Missed Calls &amp; The Vault Only</h3>
            <p className="muted small" style={{ margin: "0 0 10px" }}>
              Only missed calls on settled predictions mine new HLO, scaling smoothly with settled fees and capped cleanly per hour. Quiet rounds mint zero HLO.
            </p>
            <div className="stat">
              <span className="k">Hard supply cap</span>
              <span className="v">{fmtHlo(MAX_SUPPLY, 0)} HLO ({fmtHlo(POOL_RESERVE, 0)} pool seed)</span>
            </div>
            <div className="stat">
              <span className="k">Hourly mining cap</span>
              <span className="v up">Up to {fmtHlo(MAX_EPOCH_EMISSION, 1)} HLO/hr (1,500/day)</span>
            </div>
            <div className="stat">
              <span className="k">Added to the vault</span>
              <span className="v">+10% (up to {fmtHlo(MAX_EPOCH_VAULT_ADD, 2)} HLO/hr · 1 in {cfg.popOdds} pops)</span>
            </div>
            <div className="stat">
              <span className="k">Claim refining</span>
              <span className="v">90% to wallet · 10% to unclaimed holders</span>
            </div>
            <p className="note" style={{ margin: "10px 0 0" }}>
              <strong>Always net-deflationary:</strong> hourly burns (0.81 × F / P) strictly outpace max minting (0.55 × F / max(P, {pMinDisplay})).
            </p>
          </div>
        </div>
      </section>

      {/* Live On-Chain Counters */}
      <section className="card">
        <h3 className="card-h">Live On-Chain Counters</h3>
        <div className="grid2">
          <div>
            <div className="stat">
              <span className="k">Circulating Supply</span>
              <span className="v">{chain?.initialized ? `${fmtHlo(supply, 2)} HLO` : "Loading…"}</span>
            </div>
            <div className="stat">
              <span className="k">Total HLO Burned</span>
              <span className="v up">{c ? `${fmtHlo(c.totalBurned, 4)} HLO` : "0.0000 HLO"}</span>
            </div>
            <div className="stat">
              <span className="k">Live Vault Balance</span>
              <span className="v">{fmtHlo(vaultBalance, 4)} HLO</span>
            </div>
            <div className="stat">
              <span className="k">Total HLO Staked</span>
              <span className="v">{c ? `${fmtHlo(c.totalStaked, 2)} HLO` : "0.00 HLO"}</span>
            </div>
          </div>
          <div>
            <div className="stat">
              <span className="k">Total Paid on Claims (90%)</span>
              <span className="v">{c ? `${fmtHlo(c.totalPaid, 4)} HLO` : "0.0000 HLO"}</span>
            </div>
            <div className="stat">
              <span className="k">Total Refined (10%)</span>
              <span className="v">{c ? `${fmtHlo(c.totalRefined, 4)} HLO` : "0.0000 HLO"}</span>
            </div>
            <div className="stat">
              <span className="k">Price Floor (P_min)</span>
              <span className="v">{pMinDisplay}</span>
            </div>
            <div className="stat">
              <span className="k">Latest Settled Epoch</span>
              <span className="v">{c?.hasSettled ? `#${c.latestEpoch.toString()}` : "None yet"}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Visual Flow Strip */}
      <section className="card">
        <h3 className="card-h">How Money &amp; HLO Flow</h3>
        <div className="flows">
          <div className="flow">
            <span className="flow-box">Settled prediction (2% fee)</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Missed calls mine up to 62.5 HLO/hr + 6.25 HLO to the vault</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Blockhash check (1 in {cfg.popOdds} vault pops)</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Claim: 90% minted + 10% refining</span>
          </div>
          <div className="flow">
            <span className="flow-box">2% settled fees collected</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Hourly cron buys HLO (90% buyback, 10% treasury)</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">90% SPL burned (re-opens cap) + 10% stakers (24h drip)</span>
          </div>
        </div>
      </section>

      {/* On-Chain Addresses */}
      <section className="card">
        <h3 className="card-h">On-Chain Accounts</h3>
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
      </section>
    </>
  );
}
