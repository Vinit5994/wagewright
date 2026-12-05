import { createHash, randomBytes } from "node:crypto";

/**
 * The board's rules, copied here so this kit needs nothing from the Wagewright
 * repo. They must match the board exactly: a bid sealed or revealed any other
 * way doesn't count. protocol.test.ts pins them to known values.
 */

/** Bids are taken for 30 s after the task's consensus time. */
export const BID_WINDOW_MS = 30_000;
/** Reveals are taken for the 20 s after that. */
export const REVEAL_WINDOW_MS = 20_000;
/** With no valid bid, the task reopens once for a second round. */
export const MAX_ROUNDS = 2;
const ROUND_MS = BID_WINDOW_MS + REVEAL_WINDOW_MS;

export const TASK_KINDS = ["ledger-audit", "x402-test", "readme-review", "other"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** The board messages this kit reads or sends. Every one is JSON, at most 1 KB. */
export interface TaskPosted {
  v: 1;
  type: "task.posted";
  taskId: string;
  kind: TaskKind;
  budget: string;
  deadline: string;
  poster: string;
  detailsHash: string;
  escrowTx: string;
  /** A direct hire: only this agent's bids count. */
  for?: string;
}
export interface BidSealed {
  v: 1;
  type: "bid.sealed";
  taskId: string;
  agent: string;
  commitment: string;
}
export interface BidRevealed {
  v: 1;
  type: "bid.revealed";
  taskId: string;
  agent: string;
  price: string;
  salt: string;
}
export interface TaskAwarded {
  v: 1;
  type: "task.awarded";
  taskId: string;
  winner: string;
  price: string;
}
export interface ResultSubmitted {
  v: 1;
  type: "result.submitted";
  taskId: string;
  agent: string;
  resultHash: string;
}
export interface PayoutSent {
  v: 1;
  type: "payout.sent";
  taskId: string;
  to: string;
  amount: string;
  payoutTx: string;
  fee?: string;
}
export type BoardMessage =
  | TaskPosted
  | BidSealed
  | BidRevealed
  | TaskAwarded
  | ResultSubmitted
  | PayoutSent
  | { v: 1; type: string; taskId?: string };

export const MAX_MESSAGE_BYTES = 1024;

const ACCOUNT = /^\d+\.\d+\.\d+$/;
const HASH = /^[0-9a-f]{64}$/;
const AMOUNT = /^\d+(\.\d{1,6})?$/;

/** Parses a board message, or null for anything this kit can't trust the shape of. */
export function decode(text: string): BoardMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== "object" || m.v !== 1 || typeof m.type !== "string") return null;
  const str = (k: string, re?: RegExp) =>
    typeof m[k] === "string" && (!re || re.test(m[k] as string));
  switch (m.type) {
    case "task.posted":
      return str("taskId") &&
        TASK_KINDS.includes(m.kind as TaskKind) &&
        str("budget", AMOUNT) &&
        str("deadline") &&
        str("poster", ACCOUNT) &&
        str("detailsHash", HASH) &&
        (m.for === undefined || str("for", ACCOUNT))
        ? (m as unknown as TaskPosted)
        : null;
    case "task.awarded":
      return str("taskId") && str("winner", ACCOUNT) && str("price", AMOUNT)
        ? (m as unknown as TaskAwarded)
        : null;
    case "bid.sealed":
    case "bid.revealed":
    case "result.submitted":
      return str("taskId") && str("agent", ACCOUNT) ? (m as unknown as BoardMessage) : null;
    default:
      return m as unknown as BoardMessage;
  }
}

export function encode(msg: BoardMessage): string {
  const text = JSON.stringify(msg);
  const size = Buffer.byteLength(text, "utf8");
  if (size > MAX_MESSAGE_BYTES) throw new Error(`${msg.type} is ${size} bytes, over 1 KB`);
  return text;
}

// ---------- Money: USDC has 6 decimals ----------

export function isAmount(value: string): boolean {
  return AMOUNT.test(value);
}

/** "1.5" -> 1_500_000n */
export function toMicros(amount: string): bigint {
  if (!isAmount(amount)) throw new Error(`Not a USDC amount: ${amount}`);
  const [whole, frac = ""] = amount.split(".");
  return BigInt(whole ?? "0") * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

/** 1_500_000n -> "1.5". Prices are sealed in this form, so "0.50" becomes "0.5". */
export function fromMicros(micros: bigint): string {
  const whole = micros / 1_000_000n;
  const frac = (micros % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// ---------- Hashes ----------

export function sha256Hex(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** JSON with sorted keys, so the same object always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** The hash posted on chain for task details or a result; the text stays off chain. */
export function contentHash(value: unknown): string {
  return sha256Hex(typeof value === "string" ? value : canonicalJson(value));
}

/** The sealed bid: sha256("taskId|agent|price|salt"), with the price in canonical form. */
export function sealBid(bid: { taskId: string; agent: string; price: string; salt: string }) {
  return sha256Hex(`${bid.taskId}|${bid.agent}|${bid.price}|${bid.salt}`);
}

export function newSalt(): string {
  return randomBytes(32).toString("hex");
}

// ---------- Auction windows ----------

/** "1700000000.123456789" -> milliseconds since the epoch. */
export function consensusMs(ts: string): number {
  const [sec = "0", frac = ""] = ts.split(".");
  return Number(sec) * 1000 + Number(frac.padEnd(9, "0").slice(0, 3));
}

export interface Windows {
  round: number;
  bidOpen: number;
  bidClose: number;
  revealClose: number;
}

/** Bid and reveal windows (ms) for a round from 1, given the task's consensus time. */
export function roundWindows(postedAt: string, round: number): Windows {
  const bidOpen = consensusMs(postedAt) + (round - 1) * ROUND_MS;
  const bidClose = bidOpen + BID_WINDOW_MS;
  return { round, bidOpen, bidClose, revealClose: bidClose + REVEAL_WINDOW_MS };
}
