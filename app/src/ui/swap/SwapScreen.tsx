import { useConfig } from "../../config/context";

export function SwapScreen() {
  const cfg = useConfig();
  return (
    <div>
      <p className="muted">Swap Solana USDC and HLO directly via Jupiter with automatic Raydium CPMM fallback.</p>
      <div className="stat"><span className="k">Cluster</span><span className="v">{cfg.cluster}</span></div>
      <div className="stat"><span className="k">Program</span><span className="v mono small">{cfg.programId}</span></div>
      <p className="muted small" style={{ marginTop: 12 }}>Live quoting and execution activate once the HLO/USDC liquidity pool is seeded.</p>
    </div>
  );
}
