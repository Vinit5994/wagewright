import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The repo root: the folder with pnpm-workspace.yaml. */
export function repoRoot(start = process.cwd()): string {
  let dir = resolve(/*turbopackIgnore: true*/ start);
  for (;;) {
    if (existsSync(join(/*turbopackIgnore: true*/ dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("Run this inside the repo");
    dir = parent;
  }
}
