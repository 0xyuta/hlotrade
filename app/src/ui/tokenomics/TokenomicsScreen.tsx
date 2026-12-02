import {
  EMISSION_PER_MINUTE,
  HLO_DECIMALS,
  MAX_SUPPLY,
  POOL_RESERVE,
  TRADER_PER_MINUTE,
  VAULT_PER_MINUTE,
} from "@hlo/calc";
import { useEffect, useState } from "react";
import { useConfig } from "../../config/context";
import {
  fetchHloOnChainState,
  solscanUrl,
  type HloOnChainState,
} from "../../solana/hloProgram";
import { fmtHlo } from "../format";

export function TokenomicsScreen() {
  const cfg = useConfig();
  const [chain, setChain] = useState<HloOnChainState | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchHloOnChainState({
      rpcUrl: cfg.solanaRpc,
      programId: cfg.programId,
      hloMint: cfg.hloMint,
      usdcMint: cfg.usdcMint,
    })
      .then((res) => {
        if (alive) setChain(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint]);

  function copyAddr(label: string, val: string) {
    void navigator.clipboard?.writeText(val);
    setCopied(label);
    setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 1500);
  }

  const c = chain?.config;
  const supply = chain?.mintSupply ?? 0n;
  const addresses: { name: string; addr: string; kind: "token" | "account" }[] = [
    { name: "HLO SPL Mint", addr: cfg.hloMint, kind: "token" },
    { name: "HLO Program", addr: cfg.programId, kind: "account" },
    ...(chain
      ? [
          { name: "Global Config", addr: chain.configPda, kind: "account" as const },
          { name: "Stake Vault", addr: chain.stakeVaultPda, kind: "account" as const },
          { name: "Reward Vault", addr: chain.rewardVaultPda, kind: "account" as const },
        ]
      : []),
    { name: "Flight Builder", addr: cfg.builder, kind: "account" },
    ...(cfg.raydiumPool ? [{ name: "Raydium Pool", addr: cfg.raydiumPool.poolState, kind: "account" as const }] : []),
  ];

  return (
    <>
      <section className="card">
        <h2 className="card-h">HLO Tokenomics (Solana)</h2>
        <p className="card-sub">
          Activity-gated SPL emissions capped at {fmtHlo(MAX_SUPPLY, 0)} HLO ({HLO_DECIMALS} decimals). Quiet minutes emit zero HLO. HLO is an independent trading app routing orders through Phoenix Perps and Flight.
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

        <div className="grid2">
          <div>
            <div className="stat"><span className="k">Hard supply cap</span><span className="v">{fmtHlo(MAX_SUPPLY, 0)} HLO</span></div>
            <div className="stat"><span className="k">Initial liquidity seed</span><span className="v">{fmtHlo(POOL_RESERVE, 0)} HLO</span></div>
            <div className="stat"><span className="k">Active minute emission</span><span className="v">{fmtHlo(EMISSION_PER_MINUTE, 1)} HLO ({fmtHlo(TRADER_PER_MINUTE, 1)} traders + {fmtHlo(VAULT_PER_MINUTE, 1)} vault)</span></div>
            <div className="stat"><span className="k">Rolling vault pop odds</span><span className="v">1 in {cfg.popOdds} active minutes</span></div>
            <div className="stat"><span className="k">Claim refining</span><span className="v">90% to wallet / 10% to unclaimed holders</span></div>
            <div className="stat"><span className="k">Buyback split</span><span className="v">90% SPL burn / 10% staking (24h drip)</span></div>
          </div>
          <div>
            <div className="stat"><span className="k">Live circulating supply</span><span className="v">{chain?.initialized ? `${fmtHlo(supply, 2)} HLO` : "Pending deploy"}</span></div>
            <div className="stat"><span className="k">Total burned</span><span className="v up">{c ? `${fmtHlo(c.totalBurned, 4)} HLO` : "0.0000 HLO"}</span></div>
            <div className="stat"><span className="k">Total staked</span><span className="v">{c ? `${fmtHlo(c.totalStaked, 2)} HLO` : "0.00 HLO"}</span></div>
            <div className="stat"><span className="k">Total paid on claims</span><span className="v">{c ? `${fmtHlo(c.totalPaid, 4)} HLO` : "0.0000 HLO"}</span></div>
            <div className="stat"><span className="k">Total refined</span><span className="v">{c ? `${fmtHlo(c.totalRefined, 4)} HLO` : "0.0000 HLO"}</span></div>
            <div className="stat"><span className="k">Settled minute</span><span className="v">{c?.hasSettled ? `#${c.latestMinute.toString()}` : "None yet"}</span></div>
          </div>
        </div>
      </section>

      <section className="card">
        <h3 className="card-h">How rewards and buybacks flow</h3>
        <div className="flows">
          <div className="flow">
            <span className="flow-box">Active minute on Phoenix Flight</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">1.0 HLO to traders + 0.1 HLO to the vault</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Solana blockhash check (1 in {cfg.popOdds} pops)</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">Claim: 90% minted + 10% refining</span>
          </div>
          <div className="flow">
            <span className="flow-box">Builder USDC collected</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">90% buys HLO on Solana (10% ops)</span>
            <span className="flow-arrow">→</span>
            <span className="flow-box">90% burned (re-opens cap room) + 10% stakers</span>
          </div>
        </div>
      </section>

      <section className="card">
        <h3 className="card-h">On-chain addresses</h3>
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
