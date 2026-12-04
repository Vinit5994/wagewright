import {
  decideAuction,
  postedTaskIds,
  type AuctionOutcome,
  type BoardEntry,
  type TopicMessage,
} from "@wagewright/core";
import { publish, subscribe, type Client, type NetworkInfo } from "@wagewright/hedera";
import { caughtUpNs, isSampleTask } from "./topic.js";

export interface AuctioneerOptions {
  net: NetworkInfo;
  boardTopicId: string;
  /** The board's account; its `task.awarded` messages are the only ones that count. */
  auctioneerId: string;
  /** Client that pays as the auctioneer account. */
  client?: Client;
  /** Replaces mirror-node following (tests). */
  follow?: (onEntry: (entry: BoardEntry) => void) => () => void;
  /** Replaces posting to the topic (tests). */
  post?: (msg: TopicMessage) => Promise<{ sequence: number }>;
  /** How long after a reveal window closes to wait for the mirror node. */
  graceMs?: number;
  log?: (line: string) => void;
}

/**
 * Follows the board topic and awards each task when its reveal window closes,
 * using the same rules anyone can replay. Tasks with no valid bid after the
 * second round are left for a refund (M5).
 */
export class Auctioneer {
  private entries: BoardEntry[] = [];
  private settled = new Set<string>();
  private posting = new Set<string>();
  private stopFollow?: () => void;
  private timer?: NodeJS.Timeout;
  private readonly graceMs: number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: AuctioneerOptions) {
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

  private add(entry: BoardEntry): void {
    this.entries.push(entry);
    const m = entry.message;
    if (m?.type === "task.awarded" && entry.payer === this.opts.auctioneerId) {
      this.settled.add(m.taskId);
    }
    if (m?.type === "task.posted" && !isSampleTask(m.taskId)) {
      this.log(`task ${m.taskId}: posted by ${m.poster}, budget ${m.budget} USDC`);
    }
  }

  private send(msg: TopicMessage): Promise<{ sequence: number }> {
    if (this.opts.post) return this.opts.post(msg);
    if (!this.opts.client) throw new Error("Auctioneer needs a client or a post function");
    return publish(this.opts.client, this.opts.boardTopicId, msg);
  }

  stop(): void {
    this.stopFollow?.();
    if (this.timer) clearInterval(this.timer);
  }

  /** Current outcome of every open task, for status pages. */
  open(): AuctionOutcome[] {
    const now = caughtUpNs(this.graceMs);
    return postedTaskIds(this.entries)
      .filter((id) => !this.settled.has(id) && !isSampleTask(id))
      .map((id) => decideAuction(this.entries, id, now))
      .filter((o): o is AuctionOutcome => !!o);
  }

  /** Awards every task whose reveal window has closed. Runs every second once started. */
  async tick(): Promise<void> {
    for (const outcome of this.open()) {
      const { taskId } = outcome;
      if (this.posting.has(taskId)) continue;
      if (outcome.status === "no-bids") {
        this.settled.add(taskId);
        this.log(`task ${taskId}: no valid bids in ${outcome.round} rounds, left for refund`);
      } else if (outcome.status === "awarded" && outcome.winner) {
        this.posting.add(taskId);
        try {
          const posted = await this.send({
            v: 1,
            type: "task.awarded",
            taskId,
            winner: outcome.winner.agent,
            price: outcome.winner.price,
          });
          this.settled.add(taskId);
          const others = outcome.ranking
            .slice(1)
            .map((r) => `${r.agent} ${r.price}`)
            .join(", ");
          this.log(
            `task ${taskId}: awarded to ${outcome.winner.agent} at ${outcome.winner.price} USDC` +
              ` (round ${outcome.round}, #${posted.sequence})${others ? `; next: ${others}` : ""}`,
          );
        } catch (err) {
          this.log(`task ${taskId}: award failed, will retry: ${String(err)}`);
        } finally {
          this.posting.delete(taskId);
        }
      }
    }
  }
}
