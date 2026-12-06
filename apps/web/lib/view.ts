import {
  consensusNs,
  decideAuction,
  fromMicros,
  marginAfter,
  nsToMs,
  postedTaskIds,
  replayTask,
  settleTask,
  toMicros,
  type AuctionResult,
  type BoardEntry,
  type BookLine,
  type Mode,
  type TaskKind,
} from "@wagewright/core";

/**
 * Everything the web app shows, worked out from the three public topics alone
 * (board, books, registry). No IO here, so it is the same on every page and in tests.
 */

export type Entry = BoardEntry;

export const KIND_LABEL: Record<TaskKind, string> = {
  "ledger-audit": "Ledger audit",
  "x402-test": "x402 test",
  "readme-review": "README review",
  other: "Other",
};

const atMs = (e: Entry) => nsToMs(consensusNs(e.consensusAt));
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

// ---------- Who's who ----------

export interface Who {
  account: string;
  /** What people call it: the role for ours, the listed name for others. */
  name: string;
  /** Its ENS name, when it has one. */
  ens?: string;
  ours: boolean;
  role: string;
  summary?: string;
  kinds: TaskKind[];
  /** Fee per job (ours) or lowest price (listed). */
  price?: string;
  endpoint?: string;
}

export interface FleetIds {
  parent: string;
  /** Our agents: account, role, ENS label (null for the main agent) and what they do. */
  ours: {
    account: string;
    role: string;
    label: string | null;
    summary: string;
    kinds: TaskKind[];
    fee: string | null;
  }[];
  /** Accounts that aren't agents but show up on the topics. */
  others: Record<string, string>;
  outsideLabel: string;
}

export interface Listing {
  account: string;
  name: string;
  ens: string;
  kinds: TaskKind[];
  lowestPrice: string;
  endpoint?: string;
  at: number;
  sequence: number;
}

/** Latest valid listing per agent: only the agent's own account can list it. */
export function listingsFrom(registry: Entry[], outsideParent: string): Listing[] {
  const byAgent = new Map<string, Listing>();
  for (const e of registry) {
    const m = e.message;
    if (m?.type !== "agent.listed" || m.agent !== e.payer) continue;
    byAgent.set(m.agent, {
      account: m.agent,
      name: m.name,
      ens: `${m.name}.${outsideParent}`,
      kinds: m.kinds,
      lowestPrice: m.lowestPrice,
      endpoint: m.endpoint,
      at: atMs(e),
      sequence: e.sequence,
    });
  }
  return [...byAgent.values()].sort((a, b) => b.sequence - a.sequence);
}

export type Directory = Map<string, Who>;

export function directory(fleet: FleetIds, listings: Listing[]): Directory {
  const dir: Directory = new Map();
  for (const [account, name] of Object.entries(fleet.others)) {
    dir.set(account, { account, name, ours: false, role: name, kinds: [] });
  }
  for (const l of listings) {
    dir.set(l.account, {
      account: l.account,
      name: l.name,
      ens: l.ens,
      ours: false,
      role: "Listed agent",
      kinds: l.kinds,
      price: l.lowestPrice,
      endpoint: l.endpoint,
    });
  }
  for (const o of fleet.ours) {
    dir.set(o.account, {
      account: o.account,
      name: o.label === null ? "Wagewright" : o.role,
      ens: o.label === null ? fleet.parent : `${o.label}.${fleet.parent}`,
      ours: true,
      role: o.role,
      summary: o.summary,
      kinds: o.kinds,
      price: o.fee ?? undefined,
    });
  }
  return dir;
}

export function who(dir: Directory, account: string): Who {
  return dir.get(account) ?? { account, name: account, ours: false, role: "Account", kinds: [] };
}

// ---------- Tasks and auctions ----------

export type Stage =
  | "bidding"
  | "revealing"
  | "awarding"
  | "working"
  | "review"
  | "disputed"
  | "paying"
  | "refunding"
  | "paid"
  | "refunded";

export const STAGE_LABEL: Record<Stage, string> = {
  bidding: "Sealed bidding",
  revealing: "Revealing",
  awarding: "Awarding",
  working: "Working",
  review: "In review",
  disputed: "Disputed",
  paying: "Paying out",
  refunding: "Refunding",
  paid: "Paid",
  refunded: "Refunded",
};

export interface BidView {
  agent: string;
  commitment: string;
  sealedAt: number;
  price?: string;
  revealedAt?: number;
}

export interface TaskView {
  id: string;
  kind: TaskKind;
  budget: string;
  poster: string;
  postedAt: number;
  sequence: number;
  deadline: number;
  for?: string;
  detailsHash: string;
  escrowTx: string;
  stage: Stage;
  round: number;
  bidClose: number;
  revealClose: number;
  bids: BidView[];
  /** Valid revealed bids, best first. */
  ranking: { agent: string; price: string }[];
  winner?: { agent: string; price: string };
  /** The posted award agrees with the replay (undefined while the auction runs). */
  matches?: boolean;
  resultHash?: string;
  payout?: { to: string; amount: string; fee: string; refund: string; tx: string };
  refundTx?: string;
  ignored: { sequence: number; reason: string }[];
  /** Messages about this task, oldest first. */
  timeline: { at: number; sequence: number; type: string; payer: string }[];
}

/** Task ids posted by the M2 message check; their sample award isn't a real auction. */
export const isSampleTask = (taskId: string) => taskId.startsWith("check-");

function stageOf(state: string, auction: string | undefined): Stage {
  switch (state) {
    case "auction":
      return auction === "revealing" ? "revealing" : "bidding";
    case "award-due":
    case "reassign-due":
      return "awarding";
    case "working":
      return "working";
    case "in-review":
      return "review";
    case "disputed":
      return "disputed";
    case "payout-due":
      return "paying";
    case "refund-due":
      return "refunding";
    case "paid":
      return "paid";
    default:
      return "refunded";
  }
}

export function tasksFrom(
  board: Entry[],
  opts: { auctioneer: string; houseAgents: ReadonlySet<string>; nowNs: bigint },
): TaskView[] {
  const out: TaskView[] = [];
  for (const id of postedTaskIds(board)) {
    if (isSampleTask(id)) continue;
    const view = taskFrom(board, id, opts);
    if (view) out.push(view);
  }
  return out.sort((a, b) => b.sequence - a.sequence);
}

export function taskFrom(
  board: Entry[],
  id: string,
  opts: { auctioneer: string; houseAgents: ReadonlySet<string>; nowNs: bigint },
): TaskView | undefined {
  const mine = board.filter((e) => e.message && "taskId" in e.message && e.message.taskId === id);
  const postedEntry = mine.find(
    (e) => e.message?.type === "task.posted" && e.message.poster === e.payer,
  );
  const posted = postedEntry?.message;
  if (!postedEntry || posted?.type !== "task.posted") return undefined;
  const outcome = decideAuction(board, id, opts.nowNs);
  if (!outcome) return undefined;
  const replay = replayTask(board, id, opts.auctioneer, opts.nowNs);
  const settlement = settleTask(board, id, {
    auctioneer: opts.auctioneer,
    nowNs: opts.nowNs,
    houseAgents: opts.houseAgents,
  });

  const bids = new Map<string, BidView>();
  for (const e of mine) {
    const m = e.message;
    if (m?.type === "bid.sealed" && m.agent === e.payer && !bids.has(m.agent)) {
      bids.set(m.agent, { agent: m.agent, commitment: m.commitment, sealedAt: atMs(e) });
    }
    if (m?.type === "bid.revealed" && m.agent === e.payer) {
      const b = bids.get(m.agent);
      if (b && b.price === undefined) {
        b.price = m.price;
        b.revealedAt = atMs(e);
      }
    }
  }
  const fromBoard = (e: Entry) => e.payer === opts.auctioneer;
  const payout = mine.find((e) => fromBoard(e) && e.message?.type === "payout.sent")?.message;
  const expired = mine.find((e) => fromBoard(e) && e.message?.type === "task.expired")?.message;
  const result = [...mine].reverse().find((e) => e.message?.type === "result.submitted")?.message;
  const awards = mine.filter((e) => fromBoard(e) && e.message?.type === "task.awarded");
  const lastAward = awards.at(-1)?.message;
  const decided = outcome.status === "awarded" || outcome.status === "no-bids";

  return {
    id,
    kind: posted.kind,
    budget: posted.budget,
    poster: posted.poster,
    postedAt: atMs(postedEntry),
    sequence: postedEntry.sequence,
    deadline: Date.parse(posted.deadline),
    for: posted.for,
    detailsHash: posted.detailsHash,
    escrowTx: posted.escrowTx,
    stage: stageOf(settlement?.state ?? "auction", outcome.status),
    round: outcome.round,
    bidClose: nsToMs(outcome.windows.bidClose),
    revealClose: nsToMs(outcome.windows.revealClose),
    bids: [...bids.values()].sort((a, b) => a.sealedAt - b.sealedAt),
    ranking: outcome.ranking.map((r) => ({ agent: r.agent, price: r.price })),
    winner:
      lastAward?.type === "task.awarded"
        ? { agent: lastAward.winner, price: lastAward.price }
        : outcome.winner
          ? { agent: outcome.winner.agent, price: outcome.winner.price }
          : undefined,
    matches: decided ? replay.matches : undefined,
    resultHash: result?.type === "result.submitted" ? result.resultHash : undefined,
    payout:
      payout?.type === "payout.sent"
        ? {
            to: payout.to,
            amount: payout.amount,
            fee: payout.fee ?? "0",
            refund: payout.refund ?? "0",
            tx: payout.payoutTx,
          }
        : undefined,
    refundTx:
      expired?.type === "task.expired"
        ? expired.refundTx
        : lastAward?.type === "task.awarded"
          ? lastAward.refundTx
          : undefined,
    ignored: outcome.ignored,
    timeline: mine.map((e) => ({
      at: atMs(e),
      sequence: e.sequence,
      type: e.message!.type,
      payer: e.payer,
    })),
  };
}

export const isLive = (t: TaskView) => t.stage === "bidding" || t.stage === "revealing";

/** Every decided auction, replayed: how many posted awards match the rules. */
export function replayAll(tasks: TaskView[]): { decided: number; matching: number } {
  const decided = tasks.filter((t) => t.matches !== undefined);
  return { decided: decided.length, matching: decided.filter((t) => t.matches).length };
}

// ---------- Books ----------

export type JobSource = "board" | "direct" | "hire" | "gas" | "other";

export interface JobView {
  jobId: string;
  taskId?: string;
  at: number;
  sequence: number;
  source: JobSource;
  income: BookLine[];
  costs: BookLine[];
  incomeMicros: bigint;
  costMicros: bigint;
  externalMicros: bigint;
  profit: string;
}

export function sourceOf(jobId: string, taskId?: string): JobSource {
  // A hire is a board task the main agent posted for an outside agent, booked under its task id.
  if (jobId.startsWith("hire-")) return "hire";
  if (taskId) return "board";
  if (jobId.startsWith("check-")) return "direct";
  if (jobId.startsWith("gas-")) return "gas";
  return "other";
}

export const SOURCE_LABEL: Record<JobSource, string> = {
  board: "Board job",
  direct: "Direct sale (x402)",
  hire: "Outside hire",
  gas: "Gas top-up",
  other: "Other",
};

/**
 * Jobs the main agent booked, newest first. If the same job was booked twice (two
 * copies of the agent running at once), the bookings merge into one job: a line
 * with the same transaction counts once, and a second real payment counts too.
 */
export function jobsFrom(books: Entry[], mainAgent: string): JobView[] {
  const byId = new Map<string, JobView>();
  const add = (into: BookLine[], lines: BookLine[]) => {
    for (const l of lines) {
      if (!into.some((x) => x.tx === l.tx && x.what === l.what)) into.push(l);
    }
  };
  for (const e of [...books].sort((a, b) => a.sequence - b.sequence)) {
    const m = e.message;
    if (m?.type !== "job.booked" || e.payer !== mainAgent) continue;
    const job = byId.get(m.jobId);
    if (!job) {
      byId.set(m.jobId, {
        jobId: m.jobId,
        taskId: m.taskId,
        at: atMs(e),
        sequence: e.sequence,
        source: sourceOf(m.jobId, m.taskId),
        income: [...m.income],
        costs: [...m.costs],
        incomeMicros: 0n,
        costMicros: 0n,
        externalMicros: 0n,
        profit: m.profit,
      });
      continue;
    }
    add(job.income, m.income);
    add(job.costs, m.costs);
  }
  const out = [...byId.values()];
  for (const j of out) {
    j.incomeMicros = sum(j.income.map((l) => toMicros(l.amount)));
    j.costMicros = sum(j.costs.map((l) => toMicros(l.amount)));
    j.externalMicros = sum(
      j.costs.filter((l) => l.kind === "external").map((l) => toMicros(l.amount)),
    );
    j.profit = fromMicros(j.incomeMicros - j.costMicros);
  }
  return out.sort((a, b) => b.sequence - a.sequence);
}

export interface Totals {
  income: string;
  costs: string;
  internal: string;
  external: string;
  profit: string;
  jobs: number;
}

export function totals(jobs: JobView[]): Totals {
  const income = sum(jobs.map((j) => j.incomeMicros));
  const costs = sum(jobs.map((j) => j.costMicros));
  const external = sum(jobs.map((j) => j.externalMicros));
  return {
    income: fromMicros(income),
    costs: fromMicros(costs),
    internal: fromMicros(costs - external),
    external: fromMicros(external),
    profit: signed(income - costs),
    jobs: jobs.length,
  };
}

export const RANGES = { "24h": 86_400_000, "7d": 7 * 86_400_000, all: Infinity } as const;
export type Range = keyof typeof RANGES;

export function inRange<T extends { at: number }>(xs: T[], range: Range, nowMs: number): T[] {
  return xs.filter((x) => nowMs - x.at <= RANGES[range]);
}

/** Cumulative profit after each job, oldest first. */
export function profitCurve(jobs: JobView[]): { at: number; micros: bigint }[] {
  let run = 0n;
  return [...jobs]
    .sort((a, b) => a.sequence - b.sequence)
    .map((j) => {
      run += j.incomeMicros - j.costMicros;
      return { at: j.at, micros: run };
    });
}

// ---------- The main agent ----------

export interface AgentState {
  balance?: string;
  runwayDays?: number;
  mode?: Mode;
  at?: number;
}

export function latestStatus(books: Entry[], agent: string): AgentState {
  for (let i = books.length - 1; i >= 0; i--) {
    const e = books[i]!;
    const m = e.message;
    if (m?.type === "status" && m.agent === agent && e.payer === agent) {
      return { balance: m.balance, runwayDays: m.runwayDays, mode: m.mode, at: atMs(e) };
    }
  }
  return {};
}

export interface BidRecord {
  bids: number;
  wins: number;
  /** Finished auctions it bid in, oldest first. */
  results: AuctionResult[];
  margin: number;
}

/** How an agent did in the auctions it bid in. */
export function bidRecord(tasks: TaskView[], agent: string): BidRecord {
  const results: AuctionResult[] = [];
  for (const t of [...tasks].sort((a, b) => a.sequence - b.sequence)) {
    if (!t.bids.some((b) => b.agent === agent) || isLive(t)) continue;
    results.push(t.winner?.agent === agent ? "win" : "loss");
  }
  const wins = results.filter((r) => r === "win").length;
  return { bids: results.length, wins, results, margin: marginAfter(results) };
}

export interface EarnRecord {
  jobs: number;
  earned: string;
}

/** What one of our specialists was paid: its fee lines in the main agent's books. */
export function specialistPay(jobs: JobView[], role: string): EarnRecord {
  const lines = jobs.flatMap((j) => j.costs).filter((l) => l.what === `${role} fee`);
  return { jobs: lines.length, earned: fromMicros(sum(lines.map((l) => toMicros(l.amount)))) };
}

/** What the board paid an agent for tasks it won. */
export function boardPay(tasks: TaskView[], agent: string): EarnRecord {
  const paid = tasks.filter((t) => t.payout?.to === agent);
  return {
    jobs: paid.length,
    earned: fromMicros(sum(paid.map((t) => toMicros(t.payout!.amount)))),
  };
}

export type BidOutcome = "won" | "lost" | "live" | "not revealed";

export interface MyBid {
  task: TaskView;
  price?: string;
  outcome: BidOutcome;
}

export interface Activity {
  /** Tasks this account posted, newest first. */
  posted: TaskView[];
  /** Total budget it put in escrow. */
  escrowed: string;
  /** Bids it sealed, newest first. */
  bids: MyBid[];
  wins: number;
  /** Tasks the board paid it for, newest first. */
  paid: TaskView[];
  earned: string;
}

/** Everything one account did on the board: what it posted, bid on and was paid. */
export function activityOf(tasks: TaskView[], account: string): Activity {
  const newest = [...tasks].sort((a, b) => b.sequence - a.sequence);
  const posted = newest.filter((t) => t.poster === account);
  const bids: MyBid[] = newest.flatMap((t) => {
    const b = t.bids.find((x) => x.agent === account);
    if (!b) return [];
    const outcome: BidOutcome = isLive(t)
      ? "live"
      : t.winner?.agent === account
        ? "won"
        : b.price === undefined
          ? "not revealed"
          : "lost";
    return [{ task: t, price: b.price, outcome }];
  });
  const pay = boardPay(newest, account);
  return {
    posted,
    escrowed: fromMicros(sum(posted.map((t) => toMicros(t.budget)))),
    bids,
    wins: bids.filter((b) => b.outcome === "won").length,
    paid: newest.filter((t) => t.payout?.to === account),
    earned: pay.earned,
  };
}

// ---------- Live feed ----------

export interface FeedItem {
  at: number;
  topic: "board" | "books" | "registry";
  type: string;
  text: string;
  amount?: string;
  href?: string;
}

export function feedFrom(
  topics: { board: Entry[]; books: Entry[]; registry: Entry[] },
  dir: Directory,
  limit = 8,
): FeedItem[] {
  const name = (a: string) => who(dir, a).name;
  const items: FeedItem[] = [];
  const add = (topic: FeedItem["topic"], e: Entry) => {
    const m = e.message;
    if (!m) return;
    const at = atMs(e);
    const task = "taskId" in m && m.taskId ? m.taskId : undefined;
    if (task && isSampleTask(task)) return;
    const href = task ? `/board/${encodeURIComponent(task)}` : undefined;
    switch (m.type) {
      case "task.posted":
        items.push({
          at,
          topic,
          type: m.type,
          href,
          amount: m.budget,
          text: `${KIND_LABEL[m.kind]} posted${m.for ? ` for ${name(m.for)}` : ""}`,
        });
        break;
      case "bid.sealed":
        items.push({ at, topic, type: m.type, href, text: `${name(m.agent)} sealed a bid` });
        break;
      case "bid.revealed":
        items.push({
          at,
          topic,
          type: m.type,
          href,
          amount: m.price,
          text: `${name(m.agent)} revealed its price`,
        });
        break;
      case "task.awarded":
        items.push({
          at,
          topic,
          type: m.type,
          href,
          amount: m.price,
          text: `Awarded to ${name(m.winner)}`,
        });
        break;
      case "result.submitted":
        items.push({ at, topic, type: m.type, href, text: `${name(m.agent)} delivered` });
        break;
      case "result.accepted":
        items.push({ at, topic, type: m.type, href, text: "Poster accepted the result" });
        break;
      case "result.disputed":
        items.push({ at, topic, type: m.type, href, text: "Poster disputed the result" });
        break;
      case "payout.sent":
        items.push({ at, topic, type: m.type, href, amount: m.amount, text: `Paid ${name(m.to)}` });
        break;
      case "task.expired":
        items.push({
          at,
          topic,
          type: m.type,
          href,
          amount: m.refund,
          text: "Refunded the poster",
        });
        break;
      case "job.booked":
        items.push({
          at,
          topic,
          type: m.type,
          href: "/books",
          amount: m.profit,
          text: `${SOURCE_LABEL[sourceOf(m.jobId, m.taskId)]} booked`,
        });
        break;
      case "inference.paid":
        items.push({
          at,
          topic,
          type: m.type,
          amount: m.cost,
          text: `${name(m.caller)} paid for a model call`,
        });
        break;
      case "agent.listed":
        items.push({
          at,
          topic,
          type: m.type,
          href: `/agents/${m.agent}`,
          text: `${m.name} listed itself`,
        });
        break;
      case "status":
        items.push({
          at,
          topic,
          type: m.type,
          amount: m.balance,
          text: `${name(m.agent)} is ${m.mode}`,
        });
        break;
    }
  };
  for (const e of topics.board) add("board", e);
  for (const e of topics.books) add("books", e);
  for (const e of topics.registry) add("registry", e);
  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}

// ---------- Formatting ----------

export function signed(micros: bigint): string {
  return micros < 0n ? `-${fromMicros(-micros)}` : `+${fromMicros(micros)}`;
}

/** "0.1976" -> "0.1976", "2" -> "2.00": at least two decimals. */
export function usdc(amount: string): string {
  const neg = amount.startsWith("-");
  const plus = amount.startsWith("+");
  const body = amount.replace(/^[+-]/, "");
  const [whole = "0", frac = ""] = body.split(".");
  return `${neg ? "-" : plus ? "+" : ""}${whole}.${frac.replace(/0+$/, "").padEnd(2, "0")}`;
}

export function pct(n: number, of: number): string {
  return of === 0 ? "–" : `${Math.round((n / of) * 100)}%`;
}

export function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 19);
}

export function shortHash(h: string): string {
  return `${h.slice(0, 6)}…${h.slice(-4)}`;
}

/** A short line for a booked job, from what it was for. */
export function jobLabel(job: JobView, tasksById: Map<string, TaskView>): string {
  const task = job.taskId ? tasksById.get(job.taskId) : undefined;
  if (task && job.source === "board") return KIND_LABEL[task.kind];
  const roleFee = job.costs.find((l) => l.what.endsWith(" fee"))?.what.replace(/ fee$/, "");
  switch (job.source) {
    case "direct":
      return roleFee ? `${roleFee} check, sold over x402` : "Check sold over x402";
    case "hire": {
      const hired = job.costs.find((l) => l.what.startsWith("hired "))?.what.slice(6);
      return hired ? `Hired ${hired}` : "Outside hire";
    }
    case "gas":
      return "HBAR for gas";
    default:
      return job.taskId ? "Board job" : SOURCE_LABEL[job.source];
  }
}
