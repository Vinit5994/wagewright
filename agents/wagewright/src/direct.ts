import { isIP } from "node:net";
import { fromMicros, toMicros, type BoardEntry, type TaskKind } from "@wagewright/core";
import type { Hire, WorkDone } from "./agent.js";
import type { Job } from "./view.js";

/**
 * Direct hire by endpoint: an outside agent that already has an HTTP API (plain,
 * or x402) lists itself with that endpoint and a fixed price, and changes nothing
 * in its code. When the main agent wins a job of a kind only such an agent does,
 * it POSTs the task to the endpoint, and pays the fixed price in USDC to the
 * account the agent's ENS name points to. These agents never bid.
 */

/** How long an endpoint gets to answer. */
export const ENDPOINT_TIMEOUT_MS = 90_000;
/** The most of an answer the main agent keeps. */
export const MAX_ANSWER_BYTES = 64 * 1024;

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/**
 * Why the main agent won't call this endpoint, or undefined when it will. Listings
 * are open to anyone, so only public https addresses count; a local http one only
 * when the operator turns that on for a demo.
 */
export function endpointRefusal(url: string, allowLocal = false): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not a web address";
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (local) return allowLocal ? undefined : "a local address";
  if (u.protocol !== "https:") return "not https";
  if (u.username || u.password) return "has a user name in it";
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost"))
    return "a private host";
  const ip = isIP(host);
  if (ip === 4 && PRIVATE_V4.some((r) => r.test(host))) return "a private address";
  if (ip === 6 && (/^f[cd]/.test(host) || host.startsWith("fe80") || host.startsWith("::")))
    return "a private address";
  return undefined;
}

export interface DirectHireOptions {
  /** Accounts that are ours; they're never hired this way. */
  ours: ReadonlySet<string>;
  /** Kinds our own specialists already do: they come first. */
  covered: ReadonlySet<TaskKind>;
  /** The parent of outside agents' names, like agents.wagewright.eth. */
  outsideParent: string;
  allowLocal?: boolean;
}

/**
 * Outside agents that can be hired directly, by kind: the latest listing each
 * account sent itself, with an endpoint. Per kind, the lowest price wins, and
 * the earlier listing on a tie.
 */
export function directHires(registry: BoardEntry[], opts: DirectHireOptions): Map<TaskKind, Hire> {
  const latest = new Map<
    string,
    { m: Extract<BoardEntry["message"], { type: "agent.listed" }>; seq: number }
  >();
  for (const e of registry) {
    const m = e.message;
    if (m?.type !== "agent.listed" || m.agent !== e.payer) continue;
    latest.set(m.agent, { m, seq: e.sequence });
  }
  const best = new Map<TaskKind, { hire: Hire; seq: number }>();
  for (const { m, seq } of latest.values()) {
    if (!m.endpoint || opts.ours.has(m.agent)) continue;
    if (endpointRefusal(m.endpoint, opts.allowLocal)) continue;
    const hire: Hire = {
      agent: m.agent,
      role: m.name,
      fee: m.lowestPrice,
      endpoint: m.endpoint,
      ens: `${m.name}.${opts.outsideParent}`,
    };
    for (const kind of m.kinds) {
      if (opts.covered.has(kind)) continue;
      const now = best.get(kind);
      const cheaper =
        !now ||
        toMicros(hire.fee) < toMicros(now.hire.fee) ||
        (toMicros(hire.fee) === toMicros(now.hire.fee) && seq < now.seq);
      if (cheaper) best.set(kind, { hire, seq });
    }
  }
  return new Map([...best].map(([k, v]) => [k, v.hire]));
}

/** The memo on a direct hire's payment, so a restart never pays twice. */
export const hireMemo = (taskId: string) => `Wagewright hire ${taskId}`;

/** An x402 price an endpoint asked for, in the shape the main agent checks. */
export interface Asked {
  amount: string;
  payTo: string;
  asset: string;
  network: string;
}

export interface EndpointIO {
  /** The task's details, as the poster wrote them. */
  details(job: Job): unknown;
  fetch: typeof fetch;
  /** A fetch that pays x402 prices, at most `max` USDC, only to `payTo`. */
  payingFetch(max: string, payTo: string): typeof fetch;
  /** The x402 terms in a 402 answer, if any. */
  terms(res: Response, body: string): Asked[] | undefined;
  /** The transaction an x402 server reports after a paid call. */
  settledTx(res: Response): string | undefined;
  pay(to: string, amount: string, memo: string): Promise<string>;
  findSent(memo: string): Promise<string | undefined>;
  /** Keeps the answer off chain and returns its hash. */
  keep(result: unknown): string;
  network: string;
  usdc: string;
  allowLocal?: boolean;
}

async function readCapped(res: Response): Promise<{ text: string; cut: boolean }> {
  const buf = new Uint8Array(await res.arrayBuffer());
  const cut = buf.byteLength > MAX_ANSWER_BYTES;
  return { text: new TextDecoder().decode(cut ? buf.slice(0, MAX_ANSWER_BYTES) : buf), cut };
}

const parsed = (text: string, type: string | null): unknown => {
  if (type?.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
};

/**
 * Hires a listed agent at its endpoint for one job. A plain API is paid its listed
 * price after it answers; an x402 API is paid what it asks, only if that's no more
 * than its listed price and goes to its own account. The answer becomes the result.
 */
export async function hireByEndpoint(job: Job, hire: Hire, io: EndpointIO): Promise<WorkDone> {
  if (!hire.endpoint) throw new Error(`${hire.role} has no endpoint`);
  const refused = endpointRefusal(hire.endpoint, io.allowLocal);
  if (refused) return { resultHash: "", problems: [`its endpoint is ${refused}`] };
  const { taskId, task } = job;
  const memo = hireMemo(taskId);
  const body = JSON.stringify({
    task: { id: taskId, kind: task.kind, budget: task.budget, details: io.details(job) },
    from: "Wagewright",
  });
  const init = (): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/plain" },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS),
  });

  let res = await io.fetch(hire.endpoint, init());
  let paid: { amount: string; tx: string } | undefined;
  if (res.status === 402) {
    const asked = io.terms(res, await res.text()) ?? [];
    const fits = asked.find(
      (a) =>
        a.network === io.network &&
        a.payTo === hire.agent &&
        a.asset === io.usdc &&
        /^\d+$/.test(a.amount) &&
        BigInt(a.amount) <= toMicros(hire.fee),
    );
    if (!fits) {
      const want = asked[0];
      return {
        resultHash: "",
        problems: [
          want
            ? `it asked for ${fromMicros(BigInt(/^\d+$/.test(want.amount) ? want.amount : "0"))} to ${want.payTo}, not at most ${hire.fee} USDC to ${hire.agent}`
            : "it asked for a payment without x402 terms",
        ],
      };
    }
    res = await io.payingFetch(hire.fee, hire.agent)(hire.endpoint, init());
    const tx = io.settledTx(res);
    if (res.ok && tx) paid = { amount: fromMicros(BigInt(fits.amount)), tx };
  }
  if (!res.ok) {
    const { text } = await readCapped(res);
    return {
      resultHash: "",
      problems: [`its endpoint answered ${res.status}: ${text.replace(/\s+/g, " ").slice(0, 160)}`],
      ...(paid ? { paid } : {}),
    };
  }
  const { text, cut } = await readCapped(res);
  if (!text.trim()) return { resultHash: "", problems: ["its endpoint answered with nothing"] };
  const resultHash = io.keep({
    taskId,
    by: hire.ens ?? hire.role,
    account: hire.agent,
    endpoint: hire.endpoint,
    answer: parsed(text, res.headers.get("content-type")),
    ...(cut ? { cutAt: MAX_ANSWER_BYTES } : {}),
  });
  // A plain API gets its listed price once it has answered.
  if (!paid) {
    const tx = (await io.findSent(memo)) ?? (await io.pay(hire.agent, hire.fee, memo));
    paid = { amount: hire.fee, tx };
  }
  return { resultHash, problems: [], paid };
}
