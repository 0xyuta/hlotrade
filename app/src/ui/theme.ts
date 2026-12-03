import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "hlo:theme";

const listeners = new Set<(theme: Theme) => void>();
let currentTheme: Theme = "light";

export function getStoredTheme(): Theme {
  try {
    if (typeof window === "undefined") return "light";
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: Theme): void {
  currentTheme = theme;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", theme === "dark" ? "#06090C" : "#F6F8FA");
    }
  }
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage errors in restricted browsing contexts
  }
  for (const fn of listeners) fn(theme);
}

/** Synchronously initializes theme before React mounts (zero inline script needed under strict CSP). */
export function initTheme(): Theme {
  const initial = getStoredTheme();
  currentTheme = initial;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = initial;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", initial === "dark" ? "#06090C" : "#F6F8FA");
    }
  }
  return initial;
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof document !== "undefined") {
      const attr = document.documentElement.dataset.theme;
      if (attr === "dark" || attr === "light") return attr;
    }
    return getStoredTheme();
  });

  useEffect(() => {
    const sync = (next: Theme) => setThemeState(next);
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const setTheme = useCallback((next: Theme) => {
    applyTheme(next);
  }, []);

  const toggleTheme = useCallback(() => {
    applyTheme(currentTheme === "dark" ? "light" : "dark");
  }, []);

  return { theme, setTheme, toggleTheme };
}
