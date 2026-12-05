import { fromMicros, toMicros, type BookLine } from "@wagewright/core";
import { hashscan, type NetworkInfo } from "@wagewright/hedera";
import { signed, type AgentState, type Entry, type JobView } from "./view";

/**
 * One machine-readable summary of the main agent's business, worked out from the
 * books topic alone, with a HashScan link behind every number that a reader
 * (a person or a judging agent) may want to check. No IO here.
 */

const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
const total = (lines: BookLine[]) => sum(lines.map((l) => toMicros(l.amount)));

export interface ProofInput {
  nowMs: number;
  net: NetworkInfo;
  mainAgent?: string;
  ensName: string;
  gateway?: string;
  topics: { board?: string; books?: string; registry?: string };
  jobs: JobView[];
  books: Entry[];
  status: AgentState;
  balance: { usdc?: string; hbar?: string };
  auctions: { decided: number; matching: number };
}

export interface ProofLine {
  job: string;
  what: string;
  amount: string;
  kind: "internal" | "external";
  tx: string;
  hashscan: string;
}

export function buildProof(p: ProofInput) {
  const link = (tx: string) => hashscan.transaction(p.net, tx);
  const income = p.jobs.flatMap((j) => j.income.map((l) => ({ job: j.jobId, ...l })));
  const costs = p.jobs.flatMap((j) => j.costs.map((l) => ({ job: j.jobId, ...l })));
  const byKind = (lines: BookLine[], kind: BookLine["kind"]) =>
    total(lines.filter((l) => l.kind === kind));

  const inTotal = total(income);
  const inExternal = byKind(income, "external");
  const outTotal = total(costs);
  const outExternal = byKind(costs, "external");

  const sales = p.books.flatMap((e) => {
    const m = e.message;
    return m?.type === "inference.paid" && m.kind === "external" && e.payer === p.gateway
      ? [m]
      : [];
  });

  const line = (l: BookLine & { job: string }): ProofLine => ({
    job: l.job,
    what: l.what,
    amount: l.amount,
    kind: l.kind,
    tx: l.tx,
    hashscan: link(l.tx),
  });
  const oldestFirst = [...p.jobs].sort((a, b) => a.sequence - b.sequence);
  const firstIncome = oldestFirst.flatMap((j) => j.income.map((l) => ({ job: j.jobId, ...l })))[0];
  const firstCost = oldestFirst.flatMap((j) => j.costs.map((l) => ({ job: j.jobId, ...l })))[0];

  return {
    project: "Wagewright",
    summary:
      "An AI agent on Hedera that wins paid jobs in a sealed auction, pays its own specialists, model calls and outside agents, and books every job's income, costs and profit on a public HCS topic.",
    network: p.net.network,
    generatedAt: new Date(p.nowMs).toISOString(),
    agent: {
      account: p.mainAgent ?? null,
      ens: p.ensName,
      hashscan: p.mainAgent ? hashscan.account(p.net, p.mainAgent) : null,
      balanceUsdc: p.balance.usdc ?? null,
      balanceHbar: p.balance.hbar ?? null,
      mode: p.status.mode ?? null,
      runwayDays: p.status.runwayDays ?? null,
    },
    ledger: {
      topic: p.topics.books ?? null,
      hashscan: p.topics.books ? hashscan.topic(p.net, p.topics.books) : null,
      mirrorNode: p.topics.books
        ? `${p.net.mirrorNodeUrl}/api/v1/topics/${p.topics.books}/messages`
        : null,
      writers:
        "Only the main agent's and the model gateway's keys can write to it (HCS submit key).",
    },
    totals: {
      jobsBooked: p.jobs.length,
      income: fromMicros(inTotal),
      incomeExternal: fromMicros(inExternal),
      incomeInternal: fromMicros(inTotal - inExternal),
      costs: fromMicros(outTotal),
      costsExternal: fromMicros(outExternal),
      costsInternal: fromMicros(outTotal - outExternal),
      profit: signed(inTotal - outTotal),
      profitCountingOnlyExternalIncome: signed(inExternal - outTotal),
      gatewaySalesExternal: {
        calls: sales.length,
        usdc: fromMicros(sum(sales.map((m) => toMicros(m.cost)))),
      },
    },
    howToRead:
      "external = money from or to accounts that are not ours; internal = payments between our own accounts, such as tasks posted by our demo poster. profitCountingOnlyExternalIncome leaves out every internal income line.",
    earnsAndSpends: {
      paymentsReceivedForWork: income.length,
      inputsPaidFor: costs.length,
      firstIncome: firstIncome ? line(firstIncome) : null,
      firstCost: firstCost ? line(firstCost) : null,
    },
    auctions: {
      decided: p.auctions.decided,
      replayedWinnerMatches: p.auctions.matching,
    },
    topics: {
      board: p.topics.board ? hashscan.topic(p.net, p.topics.board) : null,
      registry: p.topics.registry ? hashscan.topic(p.net, p.topics.registry) : null,
    },
    recentJobs: p.jobs.slice(0, 10).map((j) => ({
      job: j.jobId,
      task: j.taskId ?? null,
      source: j.source,
      at: new Date(j.at).toISOString(),
      income: j.income.map((l) => line({ job: j.jobId, ...l })),
      costs: j.costs.map((l) => line({ job: j.jobId, ...l })),
      profit: j.profit,
    })),
  };
}

export type Proof = ReturnType<typeof buildProof>;
