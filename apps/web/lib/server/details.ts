import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DetailsStore } from "@wagewright/core/store";

/**
 * Task details stay off chain in the shared details store (data/details.db);
 * the board only carries their hash. On a machine without the store the
 * pages just show the hash.
 */

function repoRoot(start = process.cwd()): string | undefined {
  let dir = resolve(/*turbopackIgnore: true*/ start);
  for (;;) {
    if (existsSync(join(/*turbopackIgnore: true*/ dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

let store: DetailsStore | null | undefined;

export function detailsStore(): DetailsStore | undefined {
  if (store === undefined) {
    const root = repoRoot();
    try {
      store = root
        ? new DetailsStore(join(/*turbopackIgnore: true*/ root, "data", "details.db"))
        : null;
    } catch {
      store = null;
    }
  }
  return store ?? undefined;
}

export type Details = Record<string, unknown> & { title?: string };

export function taskDetails(hash: string): Details | undefined {
  try {
    const hit = detailsStore()?.get(hash);
    if (!hit) return undefined;
    const body = JSON.parse(hit.body) as unknown;
    return body && typeof body === "object" ? (body as Details) : { text: String(body) };
  } catch {
    return undefined;
  }
}

/** A short line for a task: its title, or the repo, account or URL it's about. */
export function taskTitle(hash: string): string | undefined {
  const d = taskDetails(hash);
  if (!d) return undefined;
  for (const key of ["title", "repo", "url", "account"] as const) {
    const v = d[key];
    if (typeof v === "string" && v) return v;
  }
  return undefined;
}
