import { fromMicros, newSalt, nsToMs, roundWindows, sealBid, toMicros } from "@wagewright/core";
import {
  makeClient,
  publish,
  readTopic,
  signer,
  type Client,
  type NetworkInfo,
  type Published,
  type TopicEntry,
} from "@wagewright/hedera";

export interface SealedBid {
  taskId: string;
  agent: string;
  price: string;
  salt: string;
  commitment: string;
  sealed: Published;
}

/** One agent's side of the auction: seal a price, then reveal it in the reveal window. */
export class Bidder {
  readonly agent: string;
  private readonly client: Client;

  constructor(
    private readonly net: NetworkInfo,
    private readonly boardTopicId: string,
    accountId: string,
    key: string,
  ) {
    this.agent = accountId;
    this.client = makeClient(net.network, signer(accountId, key));
  }

  /** Posts a sealed bid. Keep the result: the salt is needed to reveal. */
  async seal(taskId: string, price: string): Promise<SealedBid> {
    const canonical = fromMicros(toMicros(price));
    const salt = newSalt();
    const commitment = sealBid({ taskId, agent: this.agent, price: canonical, salt });
    const sealed = await publish(this.client, this.boardTopicId, {
      v: 1,
      type: "bid.sealed",
      taskId,
      agent: this.agent,
      commitment,
    });
    return { taskId, agent: this.agent, price: canonical, salt, commitment, sealed };
  }

  async reveal(bid: SealedBid): Promise<Published> {
    return publish(this.client, this.boardTopicId, {
      v: 1,
      type: "bid.revealed",
      taskId: bid.taskId,
      agent: bid.agent,
      price: bid.price,
      salt: bid.salt,
    });
  }

  /** Posts the hash of a finished result for a task this agent was awarded. */
  async submit(taskId: string, resultHash: string): Promise<Published> {
    return publish(this.client, this.boardTopicId, {
      v: 1,
      type: "result.submitted",
      taskId,
      agent: this.agent,
      resultHash,
    });
  }

  close(): void {
    this.client.close();
  }
}

/** Waits until the mirror node shows the task's `task.posted`. */
export async function waitForTask(
  net: NetworkInfo,
  boardTopicId: string,
  taskId: string,
  afterSequence = 0,
  timeoutMs = 30_000,
): Promise<TopicEntry> {
  const until = Date.now() + timeoutMs;
  let last = afterSequence;
  while (Date.now() < until) {
    const batch = await readTopic(net, boardTopicId, last);
    for (const e of batch) {
      last = e.sequence;
      if (e.message?.type === "task.posted" && e.message.taskId === taskId) return e;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`task ${taskId} didn't show on the mirror node within ${timeoutMs / 1000}s`);
}

/** Wall-clock ms at which to send reveals: just after the round's bid window closes. */
export function revealTime(postedAt: string, round = 1): number {
  return nsToMs(roundWindows(postedAt, round).bidClose) + 1000;
}
