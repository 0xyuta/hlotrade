import type { Plugin } from "vite";

export interface ChunkInfo {
  file: string;
  isEntry: boolean;
  imports: string[];
  modules: string[];
  bytes: number;
}

export interface ChunkRule {
  from: "entry" | string;
  mustNotContain: RegExp[];
}

const LAZY_SCREENS = [
  /^src\/ui\/rewards\//,
  /^src\/ui\/tokenomics\//,
  /^src\/ui\/explore\//,
  /^src\/ui\/bots\//,
  /^src\/ui\/swap\//,
  /^src\/ui\/transfer\//,
  /^src\/ui\/trade\/Chart\.tsx$/,
  /^node_modules\/lightweight-charts\//,
];

export const CHUNK_RULES: ChunkRule[] = [
  { from: "entry", mustNotContain: [/^src\/App\.tsx$/, /^src\/ui\/trade\//, ...LAZY_SCREENS] },
  { from: "src/App.tsx", mustNotContain: LAZY_SCREENS },
];

export function shortId(id: string, appDir: string): string {
  const clean = id.replace(/^\0/, "").replace(/\?.*$/, "");
  const nm = clean.lastIndexOf("/node_modules/");
  if (nm >= 0) return clean.slice(nm + 1);
  return clean.startsWith(appDir) ? clean.slice(appDir.length).replace(/^\//, "") : clean;
}

export function staticClosure(chunks: ChunkInfo[], start: ChunkInfo): ChunkInfo[] {
  const byFile = new Map(chunks.map((c) => [c.file, c]));
  const seen = new Map<string, ChunkInfo>([[start.file, start]]);
  const todo = [start];
  while (todo.length) {
    for (const f of todo.pop()!.imports) {
      const next = byFile.get(f);
      if (next && !seen.has(f)) {
        seen.set(f, next);
        todo.push(next);
      }
    }
  }
  return [...seen.values()];
}

export function checkChunks(chunks: ChunkInfo[], rules: ChunkRule[] = CHUNK_RULES): string[] {
  const problems: string[] = [];
  for (const r of rules) {
    const start =
      r.from === "entry"
        ? chunks.find((c) => c.isEntry)
        : chunks.find((c) => !c.isEntry && c.modules.includes(r.from));
    if (!start) {
      problems.push(`no chunk is built for ${r.from} (is it still imported lazily?)`);
      continue;
    }
    for (const chunk of staticClosure(chunks, start)) {
      for (const m of chunk.modules) {
        const hit = r.mustNotContain.find((re) => re.test(m));
        if (hit) problems.push(`${r.from} loads ${m} up front (rule ${hit})`);
      }
    }
  }
  return problems;
}

export function toChunkInfo(
  o: { fileName: string; isEntry: boolean; imports: string[]; modules: Record<string, unknown>; code: string },
  appDir: string,
): ChunkInfo {
  return {
    file: o.fileName,
    isEntry: o.isEntry,
    imports: [...o.imports],
    modules: Object.keys(o.modules).map((id) => shortId(id, appDir)),
    bytes: Buffer.byteLength(o.code, "utf8"),
  };
}

export function chunkCheck(appDir: string, rules: ChunkRule[] = CHUNK_RULES): Plugin {
  return {
    name: "hlo-chunk-check",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks: ChunkInfo[] = Object.values(bundle).flatMap((o) =>
        o.type === "chunk" ? [toChunkInfo(o, appDir)] : [],
      );
      const problems = checkChunks(chunks, rules);
      if (problems.length) this.error(`[hlo] the code split is broken:\n  ${problems.join("\n  ")}`);
      const entry = chunks.find((c) => c.isEntry);
      if (entry) {
        const kb = staticClosure(chunks, entry).reduce((n, c) => n + c.bytes, 0) / 1000;
        console.log(`\n[hlo] entry loads ${kb.toFixed(1)} kB of JS before App (minified, before gzip).`);
      }
    },
  };
}
