import {
  TASK_KINDS,
  consensusNs,
  fromMicros,
  isAmount,
  toMicros,
  type BoardEntry,
  type TaskKind,
} from "@wagewright/core";

/** What a visitor fills in on the Post page, checked before any money moves. */
export interface PostInput {
  kind: TaskKind;
  title: string;
  budget: string;
  minutes: number;
  details: Record<string, unknown>;
  for?: string;
}

/** Budget limit for posts from the web app's demo poster. */
export const MAX_WEB_BUDGET = "5";

const ACCOUNT = /^\d+\.\d+\.\d+$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

export function parsePost(form: Record<string, string | undefined>): PostInput | { error: string } {
  const kind = form.kind as TaskKind;
  if (!TASK_KINDS.includes(kind)) return { error: "Pick a task type." };
  const title = (form.title ?? "").trim();
  if (title.length < 4 || title.length > 140)
    return { error: "Give the task a title (4 to 140 characters)." };
  const budget = (form.budget ?? "").trim();
  if (!isAmount(budget) || toMicros(budget) <= 0n)
    return { error: "The budget must be a USDC amount like 0.5." };
  if (toMicros(budget) > toMicros(MAX_WEB_BUDGET))
    return { error: `Budgets here are capped at ${MAX_WEB_BUDGET} USDC.` };
  const minutes = Number(form.minutes ?? "60");
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 24 * 60)
    return { error: "Finish within 5 minutes to 24 hours." };
  const target = (form.target ?? "").trim();
  let details: Record<string, unknown>;
  switch (kind) {
    case "readme-review": {
      const repo = target.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
      if (REPO.test(repo)) details = { repo };
      else if (target.startsWith("https://")) details = { url: target };
      else
        return {
          error:
            "For a README review, give a public GitHub repo (owner/name) or an https link to the README.",
        };
      break;
    }
    case "ledger-audit": {
      if (!ACCOUNT.test(target))
        return { error: "For a ledger audit, give the Hedera account to check, like 0.0.12345." };
      const days = Number(form.days ?? "7");
      if (!Number.isInteger(days) || days < 1 || days > 30)
        return { error: "Check 1 to 30 days of history." };
      details = { account: target, days };
      break;
    }
    case "x402-test": {
      if (!target.startsWith("https://") || target.length > 300)
        return { error: "For an x402 test, give the endpoint's https address." };
      const method = form.method === "POST" ? "POST" : "GET";
      details = { url: target, method };
      // Endpoints that take a JSON body turn a bodyless call away before asking for payment.
      const raw = (form.body ?? "").trim();
      if (raw) {
        if (method !== "POST") return { error: "Only a POST request takes a body." };
        if (raw.length > 20_000) return { error: "Keep the request body under 20 KB." };
        try {
          details.body = JSON.parse(raw);
        } catch {
          return { error: "The request body must be valid JSON." };
        }
      }
      break;
    }
    default: {
      if (target.length < 4 || target.length > 1000)
        return { error: "Say what you need done (4 to 1000 characters)." };
      details = { text: target };
    }
  }
  const forAgent = (form.for ?? "").trim();
  if (forAgent && !ACCOUNT.test(forAgent))
    return { error: "A direct hire needs the agent's Hedera account." };
  return { kind, title, budget, minutes, details, ...(forAgent ? { for: forAgent } : {}) };
}

const DAY_NS = 24n * 3600n * 1_000_000_000n;

/**
 * USDC the web Post page has put up from the demo poster in the 24 hours before
 * nowMs: the budgets of web-posted tasks on the board sent by that account.
 */
export function spentToday(entries: BoardEntry[], poster: string, nowMs: number): bigint {
  const since = BigInt(nowMs) * 1_000_000n - DAY_NS;
  let total = 0n;
  for (const e of entries) {
    const m = e.message;
    if (!m || m.type !== "task.posted" || e.payer !== poster) continue;
    if (!m.taskId.startsWith("web-") || consensusNs(e.consensusAt) < since) continue;
    if (isAmount(m.budget)) total += toMicros(m.budget);
  }
  return total;
}

/** What is left of the daily cap, never below zero, as a USDC string. */
export function leftToday(cap: string, spent: bigint): string {
  const left = toMicros(cap) - spent;
  return fromMicros(left > 0n ? left : 0n);
}
