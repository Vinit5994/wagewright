import { createServer, type IncomingMessage, type Server } from "node:http";
import { TASK_KINDS, type TaskKind } from "@wagewright/core";
import type { Report, Specialist, SpecialistTask, Tools } from "./types.js";

/**
 * The specialists' service, which the main agent hires on localhost:
 *   POST /estimate  free: can the job be done, and at what cost to the specialist
 *   POST /solve     does the job and returns the report's hash in the details store
 * Each specialist runs with its own tools, so it pays for its own model calls and
 * x402 checks from its own account.
 */

export interface Hired {
  specialist: Specialist;
  tools: Tools;
  fee: string;
  account: string;
}

export interface ServiceOptions {
  hired: Map<TaskKind, Hired>;
  /** Reads a task's published details; returns the stored text. */
  details(hash: string): string | undefined;
  /** Stores a report; returns its hash. */
  store(report: Report): string;
  log?: (line: string) => void;
}

export interface JobRequest {
  taskId: string;
  kind: TaskKind;
  budget: string;
  detailsHash: string;
  maxTokens: number;
  /** 1 for the first try; a retry asks for fresh work. */
  attempt?: number;
}

export interface Solved {
  resultHash: string;
  verdict: Report["verdict"];
  problems: string[];
  spend: Report["spend"];
  by: string;
}

function parseJob(body: unknown): JobRequest | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.taskId !== "string" || !/^[\w.-]{1,64}$/.test(b.taskId)) return "bad taskId";
  if (typeof b.kind !== "string" || !TASK_KINDS.includes(b.kind as TaskKind)) return "bad kind";
  if (typeof b.budget !== "string") return "bad budget";
  if (typeof b.detailsHash !== "string") return "bad detailsHash";
  const maxTokens =
    typeof b.maxTokens === "number" && b.maxTokens > 0 ? Math.min(b.maxTokens, 4000) : 800;
  const attempt = typeof b.attempt === "number" && b.attempt >= 1 ? Math.floor(b.attempt) : 1;
  return {
    taskId: b.taskId,
    kind: b.kind as TaskKind,
    budget: b.budget,
    detailsHash: b.detailsHash,
    maxTokens,
    attempt,
  };
}

async function readJson(req: IncomingMessage, limit = 64_000): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("request too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
}

export function createService(opts: ServiceOptions): Server {
  const log = opts.log ?? ((l) => console.log(l));
  // One piece of work per task and attempt, so a repeated call never pays twice.
  const work = new Map<string, Promise<Solved>>();

  const taskFor = (job: JobRequest): SpecialistTask => {
    const text = opts.details(job.detailsHash);
    let details: unknown = null;
    if (text !== undefined) {
      try {
        details = JSON.parse(text);
      } catch {
        details = text;
      }
    }
    return {
      taskId: job.taskId,
      kind: job.kind,
      budget: job.budget,
      details,
      maxTokens: job.maxTokens,
    };
  };

  const solve = async (job: JobRequest, h: Hired): Promise<Solved> => {
    const report = await h.specialist.solve(taskFor(job), h.tools);
    const resultHash = opts.store(report);
    const problems = h.specialist.checklist(report);
    log(
      `${h.specialist.role}: ${job.taskId} ${report.verdict} on ${report.subject}, ` +
        `spent ${report.spend.map((s) => `${s.amount} (${s.what})`).join(" + ") || "nothing"}` +
        (problems.length ? `, problems: ${problems.join("; ")}` : ""),
    );
    return {
      resultHash,
      verdict: report.verdict,
      problems,
      spend: report.spend,
      by: h.specialist.role,
    };
  };

  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    void (async () => {
      if (req.method === "GET" && req.url === "/health") {
        return send(200, { ok: true, kinds: [...opts.hired.keys()] });
      }
      if (req.method !== "POST" || (req.url !== "/estimate" && req.url !== "/solve")) {
        return send(404, { error: "not found" });
      }
      const job = parseJob(await readJson(req));
      if (typeof job === "string") return send(400, { error: job });
      const h = opts.hired.get(job.kind);
      if (!h) return send(404, { error: `no specialist for ${job.kind}` });
      if (req.url === "/estimate") {
        const est = h.specialist.estimate(taskFor(job), h.tools);
        return send(200, { ...est, fee: h.fee, by: h.specialist.role, account: h.account });
      }
      const key = `${job.taskId}#${job.attempt}`;
      if (!work.has(key)) {
        const p = solve(job, h);
        work.set(key, p);
        p.catch(() => work.delete(key));
      }
      return send(200, await work.get(key)!);
    })().catch((err: unknown) => {
      log(
        `specialists: ${req.method} ${req.url} failed: ${String(err instanceof Error ? err.message : err)}`,
      );
      if (!res.headersSent) send(500, { error: String(err instanceof Error ? err.message : err) });
    });
  });
}
