import type { TaskKind } from "@wagewright/core";

/** A task as a specialist sees it: the board's post plus its published details. */
export interface SpecialistTask {
  taskId: string;
  kind: TaskKind;
  budget: string;
  /** The task's details, parsed from the details store (null when none were published). */
  details: unknown;
  /** Token cap for model calls on this job, from the main agent's mode. */
  maxTokens: number;
}

export type CheckStatus = "met" | "not-met" | "unknown";

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  /** What the specialist saw, in a line. */
  detail: string;
}

/** What a specialist delivers. Stored in the details store; its hash goes on the board. */
export interface Report {
  kind: TaskKind;
  taskId: string;
  by: string;
  subject: string;
  verdict: "pass" | "partial" | "fail";
  checks: Check[];
  summary: string;
  /** Model calls and payments the specialist made for this job. */
  spend: Spend[];
}

export interface Spend {
  what: string;
  amount: string;
  tx: string;
}

export type Estimate =
  { ok: true; subject: string; inference: string; outside: string } | { ok: false; reason: string };

export interface ModelCall {
  system: string;
  messages: { role: "user"; content: string }[];
  max_tokens: number;
}

/** What a specialist may use. The service gives real ones; tests give fakes. */
export interface Tools {
  /** GETs a public https page as text. Refuses private addresses and large bodies. */
  fetchText(url: string): Promise<{ status: number; text: string }>;
  /** Reads a mirror node path such as /api/v1/accounts/0.0.5. */
  mirror<T>(path: string): Promise<T>;
  /** One paid model call through the gateway, from the specialist's own account. */
  ask(call: ModelCall): Promise<{ text: string; price: string; tx?: string }>;
  /** What a model call would cost, without making it. */
  quote(call: ModelCall): string;
  /** A plain request, for the x402 Tester's unpaid first look. */
  request(url: string, init: RequestInit): Promise<Response>;
  /** The same request, paid from the specialist's own account up to a cap. */
  paidRequest(url: string, init: RequestInit, maxPrice: string): Promise<Response>;
  network: "testnet" | "mainnet";
  usdcTokenId: string;
  now(): number;
}

export interface Specialist {
  kind: TaskKind;
  role: string;
  /** Free: whether the job can be done, and what it should cost the specialist. */
  estimate(task: SpecialistTask, tools: Tools): Estimate;
  solve(task: SpecialistTask, tools: Tools): Promise<Report>;
  /** Problems with a report, empty when it is complete. The main agent runs this before delivering. */
  checklist(report: Report): string[];
}

/** A report's verdict from its checks. */
export function verdictOf(checks: Check[]): Report["verdict"] {
  if (checks.every((c) => c.status === "met")) return "pass";
  if (checks.some((c) => c.status === "met")) return "partial";
  return "fail";
}

/** Problems every report must avoid. */
export function basicProblems(report: Report, ids: readonly string[]): string[] {
  const problems: string[] = [];
  for (const id of ids) {
    if (!report.checks.some((c) => c.id === id)) problems.push(`missing check: ${id}`);
  }
  if (report.summary.trim().length < 40) problems.push("summary is missing or too short");
  if (report.verdict !== verdictOf(report.checks))
    problems.push("verdict doesn't match the checks");
  return problems;
}

/** Strips anything that would let a details string pose as instructions to the model. */
export function quoteForModel(text: string, limit: number): string {
  return text.slice(0, limit).replace(/<\/?untrusted>/gi, "");
}
