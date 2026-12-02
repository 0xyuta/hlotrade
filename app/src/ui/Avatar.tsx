const PALETTES: readonly [string, string][] = [
  ["#0ABAB5", "#3FE6DF"],
  ["#2AD4CD", "#8CEFC4"],
  ["#3A88FE", "#2AD4CD"],
  ["#6C63FF", "#3FE6DF"],
  ["#F5C451", "#2AD4CD"],
  ["#3FE3A0", "#0ABAB5"],
  ["#FF6B86", "#F5C451"],
  ["#A6F2EE", "#3A88FE"],
];

export function Avatar({ id, size = 28 }: { id: number; size?: number }) {
  const [c1, c2] = PALETTES[Math.abs(id) % PALETTES.length];
  const gid = `av-${Math.abs(id) % PALETTES.length}`;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ borderRadius: "50%", flexShrink: 0 }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={c1} />
          <stop offset="100%" stopColor={c2} />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="16" fill="#1A202B" />
      <circle cx="16" cy="16" r="10" fill="none" stroke={`url(#${gid})`} strokeWidth="3.5" />
    </svg>
  );
}
