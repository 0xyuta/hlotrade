export const MIN_CUSTOM_LEAD_SECS = 90;
export const MAX_CUSTOM_LEAD_SECS = 365 * 86_400;

const DT_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Formats a Unix timestamp (seconds) as a local `YYYY-MM-DDTHH:mm` string for `<input type="datetime-local">`. */
export function toDatetimeLocalValue(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Returns a sensible future default (~24h from now rounded up to the next hour) in local `YYYY-MM-DDTHH:mm`. */
export function defaultCustomDatetimeLocal(nowMs: number = Date.now()): string {
  const nextHourMs = Math.ceil((nowMs + 24 * 3_600 * 1000) / 3_600_000) * 3_600_000;
  return toDatetimeLocalValue(Math.floor(nextHourMs / 1000));
}

/** Parses a `datetime-local` value (`YYYY-MM-DDTHH:mm`) strictly in the user's local timezone into Unix seconds. */
export function parseDatetimeLocalToUnixSec(value: string): number | null {
  const m = DT_LOCAL_RE.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  const d = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day ||
    d.getHours() !== hour ||
    d.getMinutes() !== minute
  ) {
    return null;
  }
  return Math.floor(d.getTime() / 1000);
}

/** Validates a custom `datetime-local` expiry string against `nowSec` (`> now + 90s`, `<= now + 1 year`). */
export function validateCustomExpiry(
  value: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): { ok: true; expirySec: number } | { ok: false; error: string } {
  const parsed = parseDatetimeLocalToUnixSec(value);
  if (parsed === null) {
    return { ok: false, error: "Pick a valid end date and time." };
  }
  if (parsed <= nowSec + MIN_CUSTOM_LEAD_SECS) {
    return { ok: false, error: "End time must be at least 2 minutes in the future." };
  }
  if (parsed > nowSec + MAX_CUSTOM_LEAD_SECS) {
    return { ok: false, error: "End time must be within 1 year from now." };
  }
  return { ok: true, expirySec: parsed };
}

/** Formats a friendly local-time settlement preview, e.g. `Settles Thu, Dec 4 at 8:00 PM (local time)`. */
export function formatLocalSettlementPreview(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const datePart = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
  const timePart = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
  return `Settles ${datePart} at ${timePart} (local time)`;
}

/** Computes exact on-chain `(lockTime, expiryTime)` for either a preset duration or a custom local date/time. */
export function computeLockAndExpiry(args: {
  timingMode: "preset" | "custom";
  durationSecs: number;
  customExpiryValue: string;
  customCutoffValue?: string;
  format: "duel" | "group";
  nowSec: number;
}): { ok: true; lockTime: bigint; expiryTime: bigint } | { ok: false; error: string } {
  const { timingMode, durationSecs, customExpiryValue, customCutoffValue, format, nowSec } = args;

  let expirySec: number;
  if (timingMode === "custom") {
    const check = validateCustomExpiry(customExpiryValue, nowSec);
    if (!check.ok) return check;
    expirySec = check.expirySec;
  } else {
    expirySec = nowSec + durationSecs;
  }

  const span = expirySec - nowSec;
  let lockSec: number;

  if (timingMode === "custom" && customCutoffValue && customCutoffValue.trim()) {
    const parsedCutoff = parseDatetimeLocalToUnixSec(customCutoffValue);
    if (parsedCutoff === null) {
      return { ok: false, error: "Pick a valid entry cutoff date and time (or leave blank)." };
    }
    if (parsedCutoff <= nowSec + 60) {
      return { ok: false, error: "Entry cutoff must be at least 1 minute in the future." };
    }
    if (parsedCutoff > expirySec) {
      return { ok: false, error: "Entry cutoff must be on or before the end time." };
    }
    lockSec = parsedCutoff;
  } else if (span > 3600) {
    // For longer predictions (> 1h), allow entries up to 15 min before settlement (or 85% of span)
    const fifteenBefore = expirySec - 900;
    const pctLock = nowSec + Math.floor(span * (format === "duel" ? 0.85 : 0.8));
    lockSec = Math.min(expirySec, Math.max(fifteenBefore, pctLock));
  } else {
    const lockOffset =
      format === "duel"
        ? Math.max(45, Math.min(span - 10, Math.floor(span * 0.85)))
        : Math.max(45, Math.min(span - 10, Math.floor(span * 0.8)));
    lockSec = Math.min(expirySec, nowSec + lockOffset);
  }

  return {
    ok: true,
    lockTime: BigInt(lockSec),
    expiryTime: BigInt(expirySec),
  };
}
