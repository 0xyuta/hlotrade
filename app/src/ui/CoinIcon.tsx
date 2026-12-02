import { useState } from "react";
import { COIN_ICONS_ORIGIN } from "../config/csp";

/** Renders a Phoenix CDN logo SVG when provided, falling back to a crisp letter badge. */
export function CoinIcon({ coin, size, logoUri }: { coin: string; size: number; logoUri?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const safeUri = logoUri && logoUri.startsWith(COIN_ICONS_ORIGIN) ? logoUri : null;
  if (!safeUri || failed === safeUri) {
    return (
      <span className="coin-badge" style={{ width: size, height: size, fontSize: size * 0.5 }} aria-hidden="true">
        {coin.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      className="coin-icon"
      src={safeUri}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(safeUri)}
    />
  );
}
