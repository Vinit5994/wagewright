import type { NetworkInfo, TopicEntry } from "@wagewright/hedera";
import { readTopic } from "@wagewright/hedera";

/** Reads a whole topic from the mirror node, oldest first. */
export async function readAll(net: NetworkInfo, topicId: string): Promise<TopicEntry[]> {
  const all: TopicEntry[] = [];
  for (;;) {
    const batch = await readTopic(net, topicId, all.at(-1)?.sequence ?? 0);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** Task ids posted by the M2 message check; their sample award isn't a real auction. */
export const isSampleTask = (taskId: string) => taskId.startsWith("check-");

/** Mirror node time we trust as caught up: wall clock minus a grace period. */
export function caughtUpNs(graceMs: number): bigint {
  return BigInt(Date.now() - graceMs) * 1_000_000n;
}
