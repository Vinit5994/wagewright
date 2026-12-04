import { z } from "zod";
import { isAmount } from "./money.js";

/** Topic messages. Every message is one JSON object under Hedera's 1 KB limit. */

const account = z.string().regex(/^\d+\.\d+\.\d+$/, "expected a Hedera id like 0.0.12345");
const txId = z
  .string()
  .regex(/^\d+\.\d+\.\d+@\d+\.\d+$/, "expected a transaction id like 0.0.1@1700000000.000000000");
const hash = z.string().regex(/^[0-9a-f]{64}$/, "expected a sha-256 hex string");
const amount = z.string().refine(isAmount, "expected a USDC amount like 1.25");
const taskId = z.string().min(1).max(40);
const label = z.string().regex(/^[a-z0-9-]{1,40}$/, "expected an ENS label");

export const TASK_KINDS = ["ledger-audit", "x402-test", "readme-review", "other"] as const;
export const taskKind = z.enum(TASK_KINDS);
export type TaskKind = z.infer<typeof taskKind>;

export const MODES = ["healthy", "lean", "survival", "paused"] as const;
export type Mode = (typeof MODES)[number];

const base = { v: z.literal(1) };

export const taskPosted = z.object({
  ...base,
  type: z.literal("task.posted"),
  taskId,
  kind: taskKind,
  budget: amount,
  deadline: z.iso.datetime(),
  poster: account,
  detailsHash: hash,
  escrowTx: txId,
  /** A direct hire: only this agent's bids count. */
  for: account.optional(),
});

export const bidSealed = z.object({
  ...base,
  type: z.literal("bid.sealed"),
  taskId,
  agent: account,
  commitment: hash,
});

export const bidRevealed = z.object({
  ...base,
  type: z.literal("bid.revealed"),
  taskId,
  agent: account,
  price: amount,
  salt: hash,
});

export const taskAwarded = z.object({
  ...base,
  type: z.literal("task.awarded"),
  taskId,
  winner: account,
  price: amount,
  refundTx: txId.optional(),
  /** Set when the task moves to the next bidder because this one missed its deadline. */
  replaces: account.optional(),
});

export const resultSubmitted = z.object({
  ...base,
  type: z.literal("result.submitted"),
  taskId,
  agent: account,
  resultHash: hash,
});

/** The poster accepts a submitted result, which releases the payout. */
export const resultAccepted = z.object({
  ...base,
  type: z.literal("result.accepted"),
  taskId,
  poster: account,
});

/** The poster disputes a submitted result; the payout is held for review. */
export const resultDisputed = z.object({
  ...base,
  type: z.literal("result.disputed"),
  taskId,
  poster: account,
  reason: z.string().min(1).max(200),
});

/**
 * One transfer pays the winner, the board fee and the poster's change together,
 * so `payoutTx` covers all three amounts.
 */
export const payoutSent = z.object({
  ...base,
  type: z.literal("payout.sent"),
  taskId,
  to: account,
  amount,
  payoutTx: txId,
  feeTx: txId.optional(),
  /** Board fee kept from the price (10% for listed agents, 0 for our own). */
  fee: amount.optional(),
  /** Unspent budget returned to the poster. */
  refund: amount.optional(),
  refundTo: account.optional(),
});

/** Nobody finished the task: the whole budget went back to the poster. */
export const taskExpired = z.object({
  ...base,
  type: z.literal("task.expired"),
  taskId,
  reason: z.enum(["no-bids", "missed-deadline"]),
  refund: amount,
  refundTo: account,
  refundTx: txId,
});

const bookLine = z.object({
  what: z.string().min(1).max(40),
  amount,
  tx: txId,
  kind: z.enum(["internal", "external"]),
});
export type BookLine = z.infer<typeof bookLine>;

export const jobBooked = z.object({
  ...base,
  type: z.literal("job.booked"),
  jobId: z.string().min(1).max(40),
  taskId: taskId.optional(),
  /** Empty when the job is an input the agent bought, such as an outside agent it hired. */
  income: z.array(bookLine).max(4),
  costs: z.array(bookLine).max(8),
  profit: z.string().regex(/^-?\d+(\.\d{1,6})?$/),
});

export const inferencePaid = z.object({
  ...base,
  type: z.literal("inference.paid"),
  caller: account,
  model: z.string().min(1).max(60),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  cost: amount,
  tx: txId,
  kind: z.enum(["internal", "external"]),
});

export const agentListed = z.object({
  ...base,
  type: z.literal("agent.listed"),
  agent: account,
  name: label,
  kinds: z.array(taskKind).min(1).max(4),
  lowestPrice: amount,
  endpoint: z.url().max(200).optional(),
  profileHash: hash,
});

export const statusMessage = z.object({
  ...base,
  type: z.literal("status"),
  agent: account,
  balance: amount,
  runwayDays: z.number().nonnegative(),
  mode: z.enum(MODES),
});

export const topicMessage = z.discriminatedUnion("type", [
  taskPosted,
  bidSealed,
  bidRevealed,
  taskAwarded,
  resultSubmitted,
  resultAccepted,
  resultDisputed,
  payoutSent,
  taskExpired,
  jobBooked,
  inferencePaid,
  agentListed,
  statusMessage,
]);

export type TopicMessage = z.infer<typeof topicMessage>;
export type MessageType = TopicMessage["type"];
export type MessageOf<T extends MessageType> = Extract<TopicMessage, { type: T }>;

/** Which topic each message type goes to. */
export const TOPIC_OF: Record<MessageType, "board" | "books" | "registry"> = {
  "task.posted": "board",
  "bid.sealed": "board",
  "bid.revealed": "board",
  "task.awarded": "board",
  "result.submitted": "board",
  "result.accepted": "board",
  "result.disputed": "board",
  "payout.sent": "board",
  "task.expired": "board",
  "job.booked": "books",
  "inference.paid": "books",
  status: "books",
  "agent.listed": "registry",
};

export const MAX_MESSAGE_BYTES = 1024;

/** Validates a message and returns its JSON text. Throws if invalid or over 1 KB. */
export function encodeMessage(msg: TopicMessage): string {
  const parsed = topicMessage.parse(msg);
  const text = JSON.stringify(parsed);
  const size = Buffer.byteLength(text, "utf8");
  if (size > MAX_MESSAGE_BYTES) {
    throw new Error(`${parsed.type} is ${size} bytes, over the ${MAX_MESSAGE_BYTES}-byte limit`);
  }
  return text;
}

/** Parses topic message text. Returns null for anything that isn't a valid message. */
export function decodeMessage(text: string): TopicMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = topicMessage.safeParse(json);
  return parsed.success ? parsed.data : null;
}
