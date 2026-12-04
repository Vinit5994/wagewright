import {
  postedTaskIds,
  settleTask,
  type BoardEntry,
  type MessageOf,
  type Settlement,
  type TopicMessage,
} from "@wagewright/core";
import { publish, subscribe, type Client, type NetworkInfo } from "@wagewright/hedera";
import { caughtUpNs, isSampleTask } from "./topic.js";
import type { Treasury } from "./treasury.js";

export interface BoardOptions {
  net: NetworkInfo;
  boardTopicId: string;
  /** The board's account: it holds escrow, and only its awards and payouts count. */
  auctioneerId: string;
  /** Account that collects the 10% fee on listed agents' winnings. */
  boardFeeId: string;
  /** Our own agents, which pay no board fee. */
  houseAgents: ReadonlySet<string>;
  treasury: Treasury;
  /** Client that pays as the board account. */
  client?: Client;
  /** Replaces mirror-node following (tests). */
  follow?: (onEntry: (entry: BoardEntry) => void) => () => void;
  /** Replaces posting to the topic (tests). */
  post?: (msg: TopicMessage) => Promise<{ sequence: number }>;
  /** How long after a window closes to wait for the mirror node. */
  graceMs?: number;
  disputeWindowMs?: number;
  /** How long to wait for an escrow transfer to show on the mirror node. */
  escrowWaitMs?: number;
  log?: (line: string) => void;
}

const memo = (kind: "payout" | "refund", taskId: string) => `Wagewright ${kind} ${taskId}`;

/**
 * Runs the board from its topic. For each task it works out, with the same rules
 * anyone can replay, what is due next: an award when bidding closes, a payout once
 * the poster accepts (or stays silent through review), the next bidder when the
 * assignee misses its deadline, or a full refund when nobody delivers. No money
 * moves on a task until its escrow transfer checks out on the mirror node.
 */
export class Board {
  private entries: BoardEntry[] = [];
  private lastSeq = 0;
  private closed = new Set<string>();
  /** Escrow verdicts, and which task first used each escrow transaction. */
  private escrow = new Map<string, "ok" | "bad">();
  private escrowOwner = new Map<string, string>();
  /** A task's next step waits until the topic shows the message we just posted. */
  private waitFor = new Map<string, number>();
  private busy = new Set<string>();
  private lastState = new Map<string, string>();
  private stopFollow?: () => void;
  private timer?: NodeJS.Timeout;
  private readonly graceMs: number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: BoardOptions) {
    this.graceMs = opts.graceMs ?? 8000;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  start(): void {
    const onEntry = (entry: BoardEntry) => this.add(entry);
    this.stopFollow = this.opts.follow
      ? this.opts.follow(onEntry)
      : subscribe(this.opts.net, this.opts.boardTopicId, 0, onEntry, {
          intervalMs: 1500,
          onError: (err) => this.log(`mirror: ${String(err)}`),
        });
    this.timer = setInterval(() => void this.tick(), 1000);
  }

  stop(): void {
    this.stopFollow?.();
    if (this.timer) clearInterval(this.timer);
  }

  private add(entry: BoardEntry): void {
    this.entries.push(entry);
    this.lastSeq = Math.max(this.lastSeq, entry.sequence);
    const m = entry.message;
    if (m?.type === "task.posted" && m.poster === entry.payer) {
      if (!this.escrowOwner.has(m.escrowTx)) this.escrowOwner.set(m.escrowTx, m.taskId);
      if (!isSampleTask(m.taskId)) {
        this.log(`task ${m.taskId}: posted by ${m.poster}, budget ${m.budget} USDC`);
      }
    }
  }

  private send(msg: TopicMessage): Promise<{ sequence: number }> {
    if (this.opts.post) return this.opts.post(msg);
    if (!this.opts.client) throw new Error("Board needs a client or a post function");
    return publish(this.opts.client, this.opts.boardTopicId, msg);
  }

  private posted(taskId: string): BoardEntry | undefined {
    return this.entries.find(
      (e) =>
        e.message?.type === "task.posted" &&
        e.message.taskId === taskId &&
        e.message.poster === e.payer,
    );
  }

  /** Where every open task stands, for status pages. */
  open(): { taskId: string; settlement: Settlement }[] {
    const nowNs = caughtUpNs(this.graceMs);
    const out: { taskId: string; settlement: Settlement }[] = [];
    for (const taskId of postedTaskIds(this.entries)) {
      if (this.closed.has(taskId) || isSampleTask(taskId)) continue;
      const settlement = settleTask(this.entries, taskId, {
        auctioneer: this.opts.auctioneerId,
        nowNs,
        houseAgents: this.opts.houseAgents,
        disputeWindowMs: this.opts.disputeWindowMs,
      });
      if (settlement) out.push({ taskId, settlement });
    }
    return out;
  }

  /** Takes every step that is due. Runs every second once started. */
  async tick(): Promise<void> {
    for (const { taskId, settlement } of this.open()) {
      if (this.busy.has(taskId)) continue;
      if ((this.waitFor.get(taskId) ?? 0) > this.lastSeq) continue;
      this.busy.add(taskId);
      try {
        await this.step(taskId, settlement);
      } catch (err) {
        this.log(`task ${taskId}: ${settlement.state} failed, will retry: ${String(err)}`);
      } finally {
        this.busy.delete(taskId);
      }
    }
  }

  /** Checks a task's escrow once; true when it is funded and the escrow isn't reused. */
  private async funded(taskId: string): Promise<boolean> {
    const known = this.escrow.get(taskId);
    if (known) return known === "ok";
    const entry = this.posted(taskId);
    if (entry?.message?.type !== "task.posted") return false;
    const task: MessageOf<"task.posted"> = entry.message;
    const bad = (reason: string) => {
      this.escrow.set(taskId, "bad");
      this.closed.add(taskId);
      this.log(`task ${taskId}: not funded (${reason}); ignored`);
      return false;
    };
    const owner = this.escrowOwner.get(task.escrowTx);
    if (owner !== taskId) return bad(`escrow ${task.escrowTx} already used by ${owner}`);
    const check = await this.opts.treasury.verifyEscrow(task);
    if (check.status === "ok") {
      this.escrow.set(taskId, "ok");
      return true;
    }
    if (check.status === "bad") return bad(check.reason);
    const ageMs = Date.now() - Number(entry.consensusAt.split(".")[0]) * 1000;
    if (ageMs > (this.opts.escrowWaitMs ?? 120_000)) return bad("escrow transfer not found");
    return false; // the mirror node may not have it yet; try again next tick
  }

  private async post(taskId: string, msg: TopicMessage): Promise<number> {
    const { sequence } = await this.send(msg);
    this.waitFor.set(taskId, sequence);
    return sequence;
  }

  /** Pays from escrow once: reuses an earlier transfer with the same memo after a restart. */
  private async payOnce(
    taskId: string,
    kind: "payout" | "refund",
    legs: { to: string; amount: string }[],
  ): Promise<string> {
    const m = memo(kind, taskId);
    const earlier = await this.opts.treasury.findSent(m);
    if (earlier) {
      this.log(`task ${taskId}: ${kind} already sent in ${earlier}, posting it`);
      return earlier;
    }
    const tx = await this.opts.treasury.pay(legs, m);
    if (!tx) throw new Error(`${kind} has nothing to pay`);
    return tx;
  }

  private note(taskId: string, state: string, line: string): void {
    if (this.lastState.get(taskId) === state) return;
    this.lastState.set(taskId, state);
    this.log(`task ${taskId}: ${line}`);
  }

  private async step(taskId: string, s: Settlement): Promise<void> {
    switch (s.state) {
      case "auction":
        return;
      case "working":
        return this.note(
          taskId,
          `working ${s.assignee.agent}`,
          `${s.assignee.agent} working at ${s.assignee.price} USDC`,
        );
      case "in-review":
        return this.note(taskId, s.state, "result in, waiting for the poster to accept");
      case "disputed":
        return this.note(taskId, s.state, `poster disputed the result, payout held: ${s.reason}`);
      case "paid":
      case "expired":
        this.closed.add(taskId);
        return;

      case "award-due": {
        if (!(await this.funded(taskId))) return;
        const seq = await this.post(taskId, {
          v: 1,
          type: "task.awarded",
          taskId,
          winner: s.next.agent,
          price: s.next.price,
        });
        return this.log(
          `task ${taskId}: awarded to ${s.next.agent} at ${s.next.price} USDC (#${seq})`,
        );
      }

      case "reassign-due": {
        if (!(await this.funded(taskId))) return;
        const seq = await this.post(taskId, {
          v: 1,
          type: "task.awarded",
          taskId,
          winner: s.next.agent,
          price: s.next.price,
          replaces: s.assignee.agent,
        });
        return this.log(
          `task ${taskId}: ${s.assignee.agent} missed its deadline; moved to ${s.next.agent} at ${s.next.price} USDC (#${seq})`,
        );
      }

      case "payout-due": {
        if (!(await this.funded(taskId))) return;
        const p = s.payout;
        const tx = await this.payOnce(taskId, "payout", [
          { to: p.winner, amount: p.winnerGets },
          { to: this.opts.boardFeeId, amount: p.fee },
          { to: p.poster, amount: p.refund },
        ]);
        const seq = await this.post(taskId, {
          v: 1,
          type: "payout.sent",
          taskId,
          to: p.winner,
          amount: p.winnerGets,
          payoutTx: tx,
          fee: p.fee,
          refund: p.refund,
          refundTo: p.poster,
        });
        return this.log(
          `task ${taskId}: paid ${p.winnerGets} USDC to ${p.winner}, fee ${p.fee}, change ${p.refund} to ${p.poster} (${p.because}; ${tx}, #${seq})`,
        );
      }

      case "refund-due": {
        if (!(await this.funded(taskId))) return;
        const tx = await this.payOnce(taskId, "refund", [{ to: s.poster, amount: s.refund }]);
        const seq = await this.post(taskId, {
          v: 1,
          type: "task.expired",
          taskId,
          reason: s.reason,
          refund: s.refund,
          refundTo: s.poster,
          refundTx: tx,
        });
        return this.log(
          `task ${taskId}: ${s.reason === "no-bids" ? "no valid bids" : "nobody delivered"}; refunded ${s.refund} USDC to ${s.poster} (${tx}, #${seq})`,
        );
      }
    }
  }
}
