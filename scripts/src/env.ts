import { existsSync, readFileSync, writeFileSync, chmodSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The repo root: the folder with pnpm-workspace.yaml. */
export function repoRoot(start = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("Run this inside the repo");
    dir = parent;
  }
}

/** Path to .env, created from .env.example the first time. */
export function envPath(): string {
  const root = repoRoot();
  const path = join(root, ".env");
  if (!existsSync(path)) {
    copyFileSync(join(root, ".env.example"), path);
    chmodSync(path, 0o600);
  }
  return path;
}

/** Sets values in .env in place, keeping comments and order; adds missing keys at the end. */
export function setEnv(values: Record<string, string>): void {
  const path = envPath();
  const lines = readFileSync(path, "utf8").split("\n");
  const pending = new Map(Object.entries(values));
  const out = lines.map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    if (m && m[1] && pending.has(m[1])) {
      const value = pending.get(m[1]) as string;
      pending.delete(m[1]);
      return `${m[1]}=${value}`;
    }
    return line;
  });
  for (const [k, v] of pending) out.push(`${k}=${v}`);
  writeFileSync(path, out.join("\n"), { mode: 0o600 });
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
}
