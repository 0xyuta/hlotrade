import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateConfig, type AppConfig, type Flavour } from "./src/config/validate";

export const CONFIG_FILES: Record<Flavour, string> = {
  solana: "src/config/mainnet.json",
  devnet: "src/config/devnet.json",
  dev: "src/config/dev.json",
};

export interface BuildConfig {
  config: AppConfig | null;
}

export interface BuildDeps {
  read(file: string): string;
  warn(message: string): void;
}

const DEFAULTS: BuildDeps = {
  read: (file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"),
  warn: (m) => console.warn(m),
};

export function loadBuildConfig(flavour: Flavour, deps: Partial<BuildDeps> = {}): BuildConfig {
  const d = { ...DEFAULTS, ...deps };
  const file = CONFIG_FILES[flavour];
  const raw: unknown = JSON.parse(d.read(file));
  const v = validateConfig(raw);
  if (v.kind === "invalid") throw new Error(`[hlo] ${file} refused: ${v.reason}`);
  if (v.kind === "empty") {
    d.warn(`\n[hlo] ${file} is {}: building the "not deployed yet" page.\n`);
    return { config: null };
  }
  return { config: v.config };
}
