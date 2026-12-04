import {
  consensusNs,
  decideAuction,
  postedTaskIds,
  toMicros,
  type AuctionResult,
  type BoardEntry,
  type MessageOf,
  type Spend,
  type TaskKind,
} from "@wagewright/core";

/**
 * What the main agent knows about its jobs, worked out from the board and books
 * topics alone. After a restart it picks up every job where it left off.
 */

export type JobPhase =
  /** Open for bids and the agent hasn't bid. */
  | "can-bid"
  /** Sealed; waiting for the reveal window. */
  | "sealed"
  /** Reveal window open and the agent hasn't revealed. */
  | "reveal-due"
  /** Revealed; waiting for the award. */
  | "revealed"
  /** Awarded to the agent; the work isn't delivered yet. */
  | "work-due"
  /** Result posted; waiting for the poster and the board. */
  | "delivered"
  /** The board paid the agent; the specialist and books come next. */
  | "collect-due"
  /** Booked; nothing left to do. */
  | "booked"
  /** Not the agent's: someone else's job, its own post, a kind it can't do, or over. */
  | "none";

export interface Job {
  taskId: string;
  phase: JobPhase;
  task: MessageOf<"task.posted">;
  postedAt: string;
  /** The agent's price, once awarded. */
  price?: string;
  deadlineNs?: bigint;
  payout?: MessageOf<"payout.sent">;
}

export interface ViewOptions {
  me: string;
  auctioneer: string;
  kinds: readonly TaskKind[];
  nowNs: bigint;
  /** Task ids already booked by the agent on the books topic. */
  booked: ReadonlySet<string>;
}

const isFor = (e: BoardEntry, taskId: string) =>
  !!e.message && "taskId" in e.message && e.message.taskId === taskId;

export function jobsOf(entries: BoardEntry[], opts: ViewOptions): Job[] {
  const jobs: Job[] = [];
  for (const taskId of postedTaskIds(entries)) {
    if (taskId.startsWith("check-")) continue;
    const job = jobOf(entries, taskId, opts);
    if (job && job.phase !== "none") jobs.push(job);
  }
  return jobs;
}

export function jobOf(entries: BoardEntry[], taskId: string, opts: ViewOptions): Job | undefined {
  const { me, auctioneer, nowNs } = opts;
  const mine = entries.filter((e) => isFor(e, taskId)).sort((a, b) => a.sequence - b.sequence);
  const posted = mine.find(
    (e) => e.message?.type === "task.posted" && e.message.poster === e.payer,
  );
  if (posted?.message?.type !== "task.posted") return undefined;
  const task = posted.message;
  const base = { taskId, task, postedAt: posted.consensusAt };
  const none: Job = { ...base, phase: "none" };
  if (task.poster === me || !opts.kinds.includes(task.kind)) return none;
  if (task.for && task.for !== me) return none;

  if (opts.booked.has(taskId)) return { ...base, phase: "booked" };
  const byBoard = mine.filter((e) => e.payer === auctioneer);
  const payout = byBoard.find((e) => e.message?.type === "payout.sent")?.message;
  if (payout?.type === "payout.sent") {
    return payout.to === me ? { ...base, phase: "collect-due", payout } : none;
  }
  if (byBoard.some((e) => e.message?.type === "task.expired")) return none;

  const awards = byBoard.filter((e) => e.message?.type === "task.awarded");
  const last = awards.at(-1);
  if (last?.message?.type === "task.awarded") {
    if (last.message.winner !== me) return none;
    const delivered = mine.some(
      (e) =>
        e.message?.type === "result.submitted" &&
        e.message.agent === me &&
        e.payer === me &&
        e.sequence > last.sequence,
    );
    const postedNs = consensusNs(posted.consensusAt);
    const firstDeadline = BigInt(Date.parse(task.deadline)) * 1_000_000n;
    const deadlineNs =
      awards.length === 1
        ? firstDeadline
        : consensusNs(last.consensusAt) + (firstDeadline - postedNs);
    return {
      ...base,
      phase: delivered ? "delivered" : nowNs <= deadlineNs ? "work-due" : "none",
      price: last.message.price,
      deadlineNs,
    };
  }

  const outcome = decideAuction(entries, taskId, nowNs);
  if (!outcome) return none;
  const sealedByMe = mine.some(
    (e) =>
      e.message?.type === "bid.sealed" &&
      e.message.agent === me &&
      e.payer === me &&
      consensusNs(e.consensusAt) >= outcome.windows.bidOpen &&
      consensusNs(e.consensusAt) < outcome.windows.bidClose,
  );
  const revealedByMe = outcome.ranking.some((r) => r.agent === me);
  if (outcome.status === "bidding") return { ...base, phase: sealedByMe ? "sealed" : "can-bid" };
  if (outcome.status === "revealing") {
    if (revealedByMe) return { ...base, phase: "revealed" };
    return { ...base, phase: sealedByMe ? "reveal-due" : "none" };
  }
  return revealedByMe ? { ...base, phase: "revealed" } : none;
}

/**
 * Wins and losses in decided auctions the agent revealed a bid in, oldest first.
 * This is the history its margin is worked out from.
 */
export function auctionResults(entries: BoardEntry[], me: string, nowNs: bigint): AuctionResult[] {
  const results: AuctionResult[] = [];
  for (const taskId of postedTaskIds(entries)) {
    const o = decideAuction(entries, taskId, nowNs);
    if (o?.status !== "awarded" || !o.ranking.some((r) => r.agent === me)) continue;
    results.push(o.winner?.agent === me ? "win" : "loss");
  }
  return results;
}

/**
 * The agent's spending, from the books topic: every cost line in its `job.booked`
 * entries, plus model calls it paid for outside a job. Counted once per transaction.
 */
export function spendsOf(books: BoardEntry[], me: string): Spend[] {
  const spends: Spend[] = [];
  const seen = new Set<string>();
  const atMs = (e: BoardEntry) => Number(consensusNs(e.consensusAt) / 1_000_000n);
  for (const e of books) {
    if (e.message?.type !== "job.booked" || e.payer !== me) continue;
    for (const line of e.message.costs) {
      if (seen.has(line.tx)) continue;
      seen.add(line.tx);
      spends.push({ atMs: atMs(e), micros: toMicros(line.amount) });
    }
  }
  for (const e of books) {
    if (e.message?.type !== "inference.paid" || e.message.caller !== me) continue;
    if (seen.has(e.message.tx)) continue;
    seen.add(e.message.tx);
    spends.push({ atMs: atMs(e), micros: toMicros(e.message.cost) });
  }
  return spends;
}

/** Task ids the agent has already booked. */
export function bookedTasks(books: BoardEntry[], me: string): Set<string> {
  const ids = new Set<string>();
  for (const e of books) {
    if (e.message?.type === "job.booked" && e.payer === me && e.message.taskId) {
      ids.add(e.message.taskId);
    }
  }
  return ids;
}

/** The latest mode the agent announced on the books topic, if any. */
export function lastStatus(books: BoardEntry[], me: string): MessageOf<"status"> | undefined {
  for (let i = books.length - 1; i >= 0; i--) {
    const m = books[i]!.message;
    if (m?.type === "status" && m.agent === me && books[i]!.payer === me) return m;
  }
  return undefined;
}
