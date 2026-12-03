export const CHUNK_RELOAD_KEY = "hlo:chunk-reload-ts";
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading chunk [\w-]+ failed|ChunkLoadError/i;

/** Returns true when an error looks like a stale Vite/ESM chunk fetch failure after a fresh deploy. */
export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "string") return CHUNK_ERROR_RE.test(err);
  if (typeof err === "object") {
    const rec = err as { name?: unknown; message?: unknown; cause?: unknown };
    if (typeof rec.name === "string" && rec.name === "ChunkLoadError") return true;
    if (typeof rec.message === "string" && CHUNK_ERROR_RE.test(rec.message)) return true;
    if (rec.cause && isChunkLoadError(rec.cause)) return true;
  }
  return false;
}

/**
 * Performs at most one `window.location.reload()` within `CHUNK_RELOAD_COOLDOWN_MS`, guarded by a
 * `sessionStorage` timestamp so an offline network or broken asset can never trigger a reload loop.
 */
export function tryGuardedChunkReload(opts?: {
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  nowMs?: number;
  reload?: () => void;
}): boolean {
  const nowMs = opts?.nowMs ?? Date.now();
  let storage = opts?.storage;
  if (storage === undefined) {
    try {
      storage = typeof window !== "undefined" ? window.sessionStorage : null;
    } catch {
      storage = null;
    }
  }
  try {
    const raw = storage?.getItem(CHUNK_RELOAD_KEY);
    if (raw) {
      const prev = Number(raw);
      if (Number.isFinite(prev) && nowMs - prev >= 0 && nowMs - prev < CHUNK_RELOAD_COOLDOWN_MS) {
        return false;
      }
    }
    storage?.setItem(CHUNK_RELOAD_KEY, String(nowMs));
  } catch {
    // If sessionStorage is blocked (e.g. strict privacy mode), refuse to auto-reload to avoid any loop risk
    return false;
  }

  const reload = opts?.reload ?? (() => window.location.reload());
  reload();
  return true;
}

/** Installs Vite's `vite:preloadError` listener to transparently recover from stale hashed chunks after a deploy. */
export function installVitePreloadErrorHandler(
  target: Pick<Window, "addEventListener" | "removeEventListener"> | null = typeof window !== "undefined" ? window : null,
  reloadOpts?: Parameters<typeof tryGuardedChunkReload>[0],
): () => void {
  if (!target) return () => undefined;
  const handler = (event: Event) => {
    event.preventDefault();
    tryGuardedChunkReload(reloadOpts);
  };
  target.addEventListener("vite:preloadError", handler);
  return () => target.removeEventListener("vite:preloadError", handler);
}
