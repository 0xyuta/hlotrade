import { Component, lazy, useCallback, useState, type ComponentType, type ErrorInfo, type LazyExoticComponent, type ReactNode } from "react";
import type { Network } from "../config/validate";
import { isChunkLoadError, tryGuardedChunkReload } from "./chunkReload";

/**
 * A render or effect error unmounts everything under the nearest boundary.
 * When a fresh deployment replaces hashed Vite chunks (`Failed to fetch dynamically imported module` / `ChunkLoadError`),
 * performs a single `sessionStorage`-guarded `window.location.reload()` before showing the fallback UI.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; network?: Network | null; scope?: "page" | "screen"; onRetry?: () => void; frame?: (body: ReactNode) => ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // The message and component stack only, no props or state. React also logs the caught error itself; no error message
    // in this app carries a key.
    console.error("HLO: render error", error instanceof Error ? error.message : String(error), info.componentStack ?? "");
    if (isChunkLoadError(error)) {
      tryGuardedChunkReload();
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const onRetry = this.props.onRetry;
    if (onRetry) {
      const retry = (
        <div className="card" role="alert">
          <h1 className="card-h">Something went wrong</h1>
          <p>This view did not load cleanly. Try again, or reload the page to pick up the latest version.</p>
          <div className="row wrap">
            <button
              className="btn primary"
              onClick={() => {
                onRetry();
                this.setState({ failed: false });
              }}
            >
              Try again
            </button>
            <button className="btn" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      );
      return this.props.frame ? this.props.frame(retry) : retry;
    }
    const body = (
      <div className="card" role="alert">
        <h1 className="card-h">Something went wrong</h1>
        <p>Reload the page to load the latest version of HLO. Your predictions and balances stay safe on Solana.</p>
        <button className="btn primary wide" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
    if (this.props.scope === "screen") return body;
    return (
      <div className="app">
        <main className="main" style={{ maxWidth: 560 }}>
          {body}
        </main>
      </div>
    );
  }
}

/**
 * A lazily loaded component that can be made afresh: React keeps a failed lazy import's error for good, so "Try again"
 * (an ErrorBoundary's onRetry) needs a new lazy() around the same loader. `load` must be a stable (module-level) function.
 */
// `any` props: the same bound as React's own lazy().
export function useRetryableLazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): [LazyExoticComponent<T>, () => void] {
  const [C, setC] = useState(() => lazy(load));
  const retry = useCallback(() => setC(() => lazy(load)), [load]);
  return [C, retry];
}
