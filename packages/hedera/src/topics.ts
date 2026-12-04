import {
  KeyList,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  type Client,
  type PrivateKey,
  type PublicKey,
} from "@hiero-ledger/sdk";
import { decodeMessage, encodeMessage, type TopicMessage } from "@wagewright/core";
import type { NetworkInfo } from "./network.js";

/**
 * Creates a public topic. With `writers`, only those keys can post (any one of them);
 * without, anyone can post and readers check who paid for each message.
 */
export async function createTopic(
  client: Client,
  opts: { memo: string; writers?: PublicKey[] },
): Promise<string> {
  const tx = new TopicCreateTransaction().setTopicMemo(opts.memo);
  if (opts.writers && opts.writers.length > 0) {
    tx.setSubmitKey(KeyList.of(...opts.writers).setThreshold(1));
  }
  const receipt = await (await tx.execute(client)).getReceipt(client);
  if (!receipt.topicId) throw new Error("Topic create returned no topic id");
  return receipt.topicId.toString();
}

export interface Published {
  txId: string;
  sequence: number;
}

/**
 * Validates and posts one message, paid by the client's operator.
 * Pass `submitKey` when the topic only accepts certain writers.
 */
export async function publish(
  client: Client,
  topicId: string,
  msg: TopicMessage,
  submitKey?: PrivateKey,
): Promise<Published> {
  const tx = new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(encodeMessage(msg))
    .freezeWith(client);
  if (submitKey) await tx.sign(submitKey);
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  return {
    txId: response.transactionId.toString(),
    sequence: Number(receipt.topicSequenceNumber ?? 0),
  };
}

export interface TopicEntry {
  sequence: number;
  consensusAt: string;
  payer: string;
  message: TopicMessage | null;
  raw: string;
}

interface MirrorTopicMessages {
  messages: {
    sequence_number: number;
    consensus_timestamp: string;
    payer_account_id: string;
    message: string;
  }[];
  links: { next: string | null };
}

/**
 * Reads a topic's messages after `afterSequence`, oldest first, from the mirror node.
 * The mirror node rejects `gt:0`, so this asks for `gte:afterSequence + 1`.
 */
export async function readTopic(
  net: NetworkInfo,
  topicId: string,
  afterSequence = 0,
  limit = 100,
): Promise<TopicEntry[]> {
  const url = `${net.mirrorNodeUrl}/api/v1/topics/${topicId}/messages?sequencenumber=gte:${afterSequence + 1}&order=asc&limit=${limit}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${url}`);
  const data = (await res.json()) as MirrorTopicMessages;
  return data.messages.map((m) => {
    const raw = Buffer.from(m.message, "base64").toString("utf8");
    return {
      sequence: m.sequence_number,
      consensusAt: m.consensus_timestamp,
      payer: m.payer_account_id,
      message: decodeMessage(raw),
      raw,
    };
  });
}

/**
 * Follows a topic: calls `onEntry` for every message after `fromSequence`,
 * polling the mirror node. Returns a function that stops it.
 * Callers keep the last sequence they handled and resume from it after a restart.
 */
export function subscribe(
  net: NetworkInfo,
  topicId: string,
  fromSequence: number,
  onEntry: (entry: TopicEntry) => void | Promise<void>,
  opts: { intervalMs?: number; onError?: (err: unknown) => void } = {},
): () => void {
  let last = fromSequence;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const tick = async () => {
    try {
      for (;;) {
        const batch = await readTopic(net, topicId, last);
        for (const entry of batch) {
          if (stopped) return;
          await onEntry(entry);
          last = entry.sequence;
        }
        if (batch.length < 100) break;
      }
    } catch (err) {
      opts.onError?.(err);
    }
    if (!stopped) timer = setTimeout(tick, opts.intervalMs ?? 2000);
  };
  void tick();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
