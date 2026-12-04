import { fromMicros } from "@wagewright/core";
import {
  basicProblems,
  finishText,
  verdictOf,
  type Check,
  type ModelCall,
  type Report,
  type Specialist,
  type Tools,
} from "./types.js";

/**
 * Ledger Auditor: reads an account's record from the mirror node and checks it
 * against the Hedera "Most Profitable Agent" rules: a live account that holds
 * USDC, trades on-chain, earns from others, earns more than it spends, and keeps
 * its records on a consensus topic. The checks come from the ledger; the model
 * only writes the summary.
 *
 * Details: { account: "0.0.123", days?: 1 to 30 (default 7) }
 */

const CHECKS = ["exists", "usdc", "active", "earns", "profitable", "hcs"] as const;
const MAX_PAGES = 10;

interface MirrorAccount {
  account: string;
  deleted?: boolean;
  balance?: { tokens?: { token_id: string; balance: number }[] };
}
interface MirrorTx {
  transaction_id: string;
  name: string;
  result: string;
  consensus_timestamp: string;
  token_transfers?: { token_id: string; account: string; amount: number }[];
}
interface MirrorTxPage {
  transactions: MirrorTx[];
  links?: { next?: string | null };
}

export interface AuditTarget {
  account: string;
  days: number;
}

export function auditTarget(details: unknown): AuditTarget | string {
  const d = (details ?? {}) as { account?: unknown; days?: unknown };
  if (typeof d.account !== "string" || !/^0\.0\.\d{1,12}$/.test(d.account)) {
    return "the task gives no Hedera account id (0.0.x)";
  }
  const days = typeof d.days === "number" && d.days >= 1 && d.days <= 30 ? Math.floor(d.days) : 7;
  return { account: d.account, days };
}

export interface LedgerFacts {
  account?: MirrorAccount;
  txs: MirrorTx[];
  /** True when the window had more transactions than the auditor read. */
  truncated: boolean;
}

export async function readLedger(t: AuditTarget, tools: Tools): Promise<LedgerFacts> {
  let account: MirrorAccount | undefined;
  try {
    account = await tools.mirror<MirrorAccount>(`/api/v1/accounts/${t.account}?transactions=false`);
  } catch {
    return { txs: [], truncated: false };
  }
  const since = Math.floor(tools.now() / 1000) - t.days * 86_400;
  let path: string | undefined =
    `/api/v1/transactions?account.id=${t.account}&timestamp=gte:${since}&limit=100&order=desc`;
  const txs: MirrorTx[] = [];
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const res: MirrorTxPage = await tools.mirror<MirrorTxPage>(path);
    txs.push(...res.transactions);
    path = res.links?.next ?? undefined;
  }
  return { account, txs, truncated: !!path };
}

export function auditChecks(t: AuditTarget, facts: LedgerFacts, usdc: string): Check[] {
  const ok = facts.txs.filter((x) => x.result === "SUCCESS");
  let inMicros = 0n;
  let outMicros = 0n;
  const payers = new Set<string>();
  for (const tx of ok) {
    for (const tt of tx.token_transfers ?? []) {
      if (tt.token_id !== usdc || tt.account !== t.account) continue;
      if (tt.amount > 0) {
        inMicros += BigInt(tt.amount);
        for (const other of tx.token_transfers ?? []) {
          if (other.token_id === usdc && other.amount < 0) payers.add(other.account);
        }
      } else outMicros += BigInt(-tt.amount);
    }
  }
  const hcs = ok.filter((x) => x.name === "CONSENSUSSUBMITMESSAGE").length;
  const holds = facts.account?.balance?.tokens?.find((x) => x.token_id === usdc);
  const window = `the last ${t.days} days${facts.truncated ? " (first 1000 transactions)" : ""}`;
  const exists = !!facts.account && !facts.account.deleted;
  const c = (id: string, label: string, status: Check["status"], detail: string): Check => ({
    id,
    label,
    status,
    detail,
  });
  if (!exists) {
    return CHECKS.map((id) =>
      c(id, id, id === "exists" ? "not-met" : "unknown", "account not found or deleted"),
    );
  }
  return [
    c("exists", "Live account", "met", `${t.account} exists and is not deleted`),
    c(
      "usdc",
      "Holds USDC",
      holds ? "met" : "not-met",
      holds ? `${fromMicros(BigInt(holds.balance))} USDC` : "USDC not associated",
    ),
    c(
      "active",
      "Trades on-chain",
      ok.length > 0 ? "met" : "not-met",
      `${ok.length} successful transactions in ${window}`,
    ),
    c(
      "earns",
      "Earns from others",
      inMicros > 0n ? "met" : "not-met",
      `${fromMicros(inMicros)} USDC received from ${payers.size} accounts in ${window}`,
    ),
    c(
      "profitable",
      "Earns more than it spends",
      inMicros > outMicros ? "met" : "not-met",
      `in ${fromMicros(inMicros)}, out ${fromMicros(outMicros)}, net ${fromMicros(inMicros - outMicros)} USDC`,
    ),
    c(
      "hcs",
      "Keeps records on a topic",
      hcs > 0 ? "met" : "not-met",
      `${hcs} topic messages submitted in ${window}`,
    ),
  ];
}

export function auditSummary(t: AuditTarget, checks: Check[], maxTokens: number): ModelCall {
  const list = checks.map((c) => `- ${c.label}: ${c.status} (${c.detail})`).join("\n");
  return {
    system:
      "You are the Ledger Auditor. You get checks worked out from a Hedera account's mirror node record, " +
      "against the rules for the most profitable AI agent. Write at most 100 words: whether the account " +
      "qualifies, the weakest point, and one thing to do next. Use only the figures given.",
    messages: [{ role: "user", content: `Account ${t.account}\n\n${list}` }],
    max_tokens: Math.min(maxTokens, 500),
  };
}

export const ledgerAuditor: Specialist = {
  kind: "ledger-audit",
  role: "Ledger Auditor",

  estimate(task, tools) {
    const t = auditTarget(task.details);
    if (typeof t === "string") return { ok: false, reason: t };
    const sample = auditSummary(
      t,
      auditChecks(t, { txs: [], truncated: false }, ""),
      task.maxTokens,
    );
    return { ok: true, subject: t.account, inference: tools.quote(sample), outside: "0" };
  },

  async solve(task, tools) {
    const t = auditTarget(task.details);
    if (typeof t === "string") throw new Error(t);
    const checks = auditChecks(t, await readLedger(t, tools), tools.usdcTokenId);
    const answer = await tools.ask(auditSummary(t, checks, task.maxTokens));
    const report: Report = {
      kind: "ledger-audit",
      taskId: task.taskId,
      by: "Ledger Auditor",
      subject: t.account,
      verdict: verdictOf(checks),
      checks,
      summary: finishText(answer.text, answer.cut),
      spend: answer.tx ? [{ what: "model call", amount: answer.price, tx: answer.tx }] : [],
    };
    return report;
  },

  checklist: (report) => basicProblems(report, CHECKS),
};
