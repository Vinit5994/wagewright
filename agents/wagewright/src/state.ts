import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SealedBid } from "@wagewright/board/bidder";
import type { Hire, WorkDone } from "./agent.js";

interface Saved {
  bids: Record<string, Omit<SealedBid, "sealed">>;
  skipped: Record<string, string>;
  work: Record<string, WorkDone & { hire: Hire }>;
  attempts: Record<string, number>;
}

/**
 * The little the agent can't read back from the topics: the salts of its sealed bids
 * (needed to reveal), and what each job's work cost and how often it was tried. Kept in a JSON file so a
 * restart can still reveal and book. Pass ":memory:" in tests.
 */
export class AgentState {
  private data: Saved = { bids: {}, skipped: {}, work: {}, attempts: {} };

  constructor(private readonly path: string) {
    if (path !== ":memory:" && existsSync(path)) {
      this.data = { ...this.data, ...(JSON.parse(readFileSync(path, "utf8")) as Partial<Saved>) };
    }
  }

  private save(): void {
    if (this.path === ":memory:") return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  bid(taskId: string): SealedBid | undefined {
    const b = this.data.bids[taskId];
    return b ? ({ ...b, sealed: { txId: "", sequence: 0 } } as SealedBid) : undefined;
  }

  saveBid(bid: SealedBid): void {
    const { taskId, agent, price, salt, commitment } = bid;
    this.data.bids[bid.taskId] = { taskId, agent, price, salt, commitment };
    this.save();
  }

  skipped(taskId: string): string | undefined {
    return this.data.skipped[taskId];
  }

  skip(taskId: string, reason: string): void {
    this.data.skipped[taskId] = reason;
    this.save();
  }

  work(taskId: string): (WorkDone & { hire: Hire }) | undefined {
    return this.data.work[taskId];
  }

  saveWork(taskId: string, work: WorkDone & { hire: Hire }): void {
    this.data.work[taskId] = work;
    this.save();
  }

  /** How many times the agent has handed this job to its specialist. */
  attempts(taskId: string): number {
    return this.data.attempts[taskId] ?? 0;
  }

  countAttempt(taskId: string): void {
    this.data.attempts[taskId] = this.attempts(taskId) + 1;
    this.save();
  }
}
