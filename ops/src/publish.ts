import { execFile } from "node:child_process";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import type { Config } from "./config.js";
import { R2 } from "./r2.js";

const execFileAsync = promisify(execFile);

export interface PutOpts {
  /** Edge/browser cache lifetime. Unset keeps the store's default. */
  maxAgeSeconds?: number;
  /** Store the body gzipped with `content-encoding: gzip`. Only R2 does: the local directory keeps plain text, which its readers take as is. */
  gzip?: boolean;
}

export interface Publisher {
  put(path: string, body: string | Uint8Array<ArrayBuffer>, contentType: string, opts?: PutOpts): Promise<void>;
}

export class LocalPublisher implements Publisher {
  constructor(private readonly dir: string) {}
  async put(path: string, body: string | Uint8Array<ArrayBuffer>, _contentType?: string, _opts?: PutOpts) {
    const p = join(this.dir, path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.tmp`, body);
    renameSync(`${p}.tmp`, p);
  }
}

/** Cloudflare R2, read by the app through the bucket's public URL. Untrusted: the app checks every proof against the on-chain root. */
export class R2Publisher implements Publisher {
  constructor(private readonly r2: Pick<R2, "put">, private readonly prefix: string) {}
  async put(path: string, body: string | Uint8Array<ArrayBuffer>, contentType: string, opts: PutOpts = {}) {
    const headers: Record<string, string> = { "content-type": contentType };
    if (opts.maxAgeSeconds !== undefined) headers["cache-control"] = `public, max-age=${opts.maxAgeSeconds}`;
    if (opts.gzip) headers["content-encoding"] = "gzip";
    const payload = opts.gzip ? gzipSync(body) : body;
    await this.r2.put(`${this.prefix}${path}`, payload, headers);
  }
}

/** Publishes directly to Cloudflare R2 using the authenticated `wrangler` CLI (no S3 keys needed). */
export class WranglerR2Publisher implements Publisher {
  constructor(private readonly bucket: string, private readonly prefix: string) {}
  async put(path: string, body: string | Uint8Array<ArrayBuffer>, contentType: string, opts: PutOpts = {}) {
    const tmp = join(tmpdir(), `hlo-r2-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
    writeFileSync(tmp, body);
    const args = [
      "wrangler",
      "r2",
      "object",
      "put",
      `${this.bucket}/${this.prefix}${path}`,
      "--file",
      tmp,
      "--content-type",
      contentType,
      "--remote",
    ];
    if (opts.maxAgeSeconds !== undefined) args.push("--cache-control", `public, max-age=${opts.maxAgeSeconds}`);
    try {
      await execFileAsync("npx", args, { maxBuffer: 4 * 1024 * 1024 });
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function makePublisher(cfg: Config): Publisher {
  const p = cfg.publish;
  if (p.kind === "r2") return new R2Publisher(new R2(p.creds), p.prefix);
  if (p.kind === "wrangler") return new WranglerR2Publisher(p.bucket, p.prefix);
  return new LocalPublisher(p.dir);
}

export const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1);
