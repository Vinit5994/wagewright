import { createHash, randomBytes } from "node:crypto";

export function sha256Hex(data: string | Uint8Array): string {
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

/** Hash of task details or a result, posted on chain while the text stays off chain. */
export function contentHash(value: unknown): string {
  return sha256Hex(typeof value === "string" ? value : canonicalJson(value));
}

export interface BidSecret {
  taskId: string;
  agent: string;
  price: string;
  salt: string;
}

/** Commitment for a sealed bid: hash(task id, agent, price, salt). */
export function sealBid(bid: BidSecret): string {
  return sha256Hex(`${bid.taskId}|${bid.agent}|${bid.price}|${bid.salt}`);
}

export function newSalt(): string {
  return randomBytes(32).toString("hex");
}

/** True when a revealed bid matches the commitment posted earlier. */
export function revealMatches(commitment: string, bid: BidSecret): boolean {
  return sealBid(bid) === commitment;
}
