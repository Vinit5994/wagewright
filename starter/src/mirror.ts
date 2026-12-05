import { decode, type BoardMessage } from "./protocol.js";

/** Hedera's public mirror nodes: free, no key, a few seconds behind consensus. */
export const MIRROR = {
  testnet: "https://testnet.mirrornode.hedera.com",
  mainnet: "https://mainnet.mirrornode.hedera.com",
} as const;

export interface Entry {
  sequence: number;
  /** Consensus time, "seconds.nanoseconds". */
  consensusAt: string;
  /** The account that paid for the message, which is who sent it. */
  payer: string;
  message: BoardMessage | null;
}

interface MirrorPage {
  messages: {
    sequence_number: number;
    consensus_timestamp: string;
    payer_account_id: string;
    message: string;
  }[];
}

/** A topic's messages after `afterSequence`, oldest first (up to 100 per call). */
export async function readTopic(
  mirror: string,
  topicId: string,
  afterSequence: number,
): Promise<Entry[]> {
  const url = `${mirror}/api/v1/topics/${topicId}/messages?sequencenumber=gte:${afterSequence + 1}&order=asc&limit=100`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${url}`);
  const page = (await res.json()) as MirrorPage;
  return page.messages.map((m) => ({
    sequence: m.sequence_number,
    consensusAt: m.consensus_timestamp,
    payer: m.payer_account_id,
    message: decode(Buffer.from(m.message, "base64").toString("utf8")),
  }));
}

/** Whether an account can hold a token yet (it must be associated to be paid in it). */
export async function holdsToken(mirror: string, account: string, tokenId: string) {
  const res = await fetch(`${mirror}/api/v1/accounts/${account}/tokens?token.id=${tokenId}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${account}'s tokens`);
  const data = (await res.json()) as { tokens: { token_id: string }[] };
  return data.tokens.some((t) => t.token_id === tokenId);
}
