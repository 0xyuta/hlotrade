import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { loadBuildConfig } from "./buildConfig";
import { chunkCheck } from "./chunkCheck";
import { cspFor } from "./src/config/csp";
import type { Flavour } from "./src/config/validate";

const APP_DIR = fileURLToPath(new URL(".", import.meta.url));

function flavourOf(mode: string, command: "serve" | "build"): Flavour {
  if (mode === "solana") return "solana";
  if (mode === "devnet") return "devnet";
  return command === "serve" ? "dev" : "solana";
}

function contentSecurityPolicy(flavour: Flavour): Plugin {
  let policy = "";
  return {
    name: "hlo-csp",
    apply: "build",
    buildStart() {
      const b = loadBuildConfig(flavour);
      policy = cspFor(b.config);
    },
    transformIndexHtml(html) {
      const attr = policy.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      return html.replace(
        /(<meta charset="UTF-8" \/>)/,
        `$1\n    <meta http-equiv="Content-Security-Policy" content="${attr}" />`,
      );
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const flavour = flavourOf(mode, command);
  if (command === "serve" && mode !== "test") loadBuildConfig(flavour);
  return {
    define: { __HLO_FLAVOUR__: JSON.stringify(flavour) },
    plugins: [react(), contentSecurityPolicy(flavour), chunkCheck(APP_DIR)],
    server: { port: 5173, strictPort: true },
    build: { target: "es2022" },
    test: { environment: "node", include: ["test/**/*.test.{ts,tsx}"] },
  };
});
