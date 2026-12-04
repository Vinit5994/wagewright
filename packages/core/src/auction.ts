import { toMicros } from "./money.js";
import { revealMatches } from "./hash.js";
import type { TopicMessage } from "./messages.js";

/**
 * Sealed-bid auction rules. Everything is decided from board topic entries and
 * their consensus timestamps, so anyone can replay a task and get the same award.
 */

/** Bids are taken for 30 s after the task's consensus time. */
export const BID_WINDOW_MS = 30_000;
/** Reveals are taken for the 10 s after that. */
export const REVEAL_WINDOW_MS = 20_000;
/** With no valid bid, the task reopens once, then it is refunded. */
export const MAX_ROUNDS = 2;
const ROUND_MS = BID_WINDOW_MS + REVEAL_WINDOW_MS;

/** One board topic message as read from the mirror node. */
export interface BoardEntry {
  sequence: number;
  /** Consensus timestamp, "seconds.nanoseconds". */
  consensusAt: string;
  /** Account that paid for (and so sent) the message. */
  payer: string;
  message: TopicMessage | null;
}

export interface RoundWindows {
  round: number;
  bidOpen: bigint;
  bidClose: bigint;
  revealClose: bigint;
}

export interface RankedBid {
  agent: string;
  price: string;
  sealedAt: string;
  sealedSeq: number;
  revealedSeq: number;
}

export type AuctionStatus = "bidding" | "revealing" | "awarded" | "no-bids";

export interface AuctionOutcome {
  taskId: string;
  status: AuctionStatus;
  /** Round being run or decided, from 1. */
  round: number;
  windows: RoundWindows;
  budget: string;
  poster: string;
  /** Valid revealed bids, best first. The next one takes over if the winner misses its deadline. */
  ranking: RankedBid[];
  winner?: RankedBid;
  /** Entries that didn't count, and why. */
  ignored: { sequence: number; reason: string }[];
}

/** "1700000000.123456789" -> nanoseconds since the epoch. */
export function consensusNs(ts: string): bigint {
  const [sec = "0", frac = ""] = ts.split(".");
  return BigInt(sec) * 1_000_000_000n + BigInt(frac.padEnd(9, "0").slice(0, 9));
}

export function nsToMs(ns: bigint): number {
  return Number(ns / 1_000_000n);
}

/** Bid and reveal windows for a round (from 1), given the task's consensus time. */
export function roundWindows(postedAt: string, round: number): RoundWindows {
  const start = consensusNs(postedAt) + BigInt((round - 1) * ROUND_MS) * 1_000_000n;
  const bidClose = start + BigInt(BID_WINDOW_MS) * 1_000_000n;
  return {
    round,
    bidOpen: start,
    bidClose,
    revealClose: bidClose + BigInt(REVEAL_WINDOW_MS) * 1_000_000n,
  };
}

function taskIdOf(m: TopicMessage): string | undefined {
  return "taskId" in m ? (m.taskId as string | undefined) : undefined;
}

/**
 * Decides one task's auction from the board topic, as of `nowNs`
 * (pass the latest time you know the mirror node has caught up to).
 * Returns undefined when the topic has no valid `task.posted` for the id.
 */
export function decideAuction(
  entries: BoardEntry[],
  taskId: string,
  nowNs: bigint,
): AuctionOutcome | undefined {
  const mine = entries
    .filter((e) => e.message && taskIdOf(e.message) === taskId)
    .sort((a, b) => a.sequence - b.sequence);
  const ignored: AuctionOutcome["ignored"] = [];

  const postedEntry = mine.find(
    (e) => e.message?.type === "task.posted" && e.message.poster === e.payer,
  );
  if (!postedEntry || postedEntry.message?.type !== "task.posted") return undefined;
  const task = postedEntry.message;
  const budget = toMicros(task.budget);

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const w = roundWindows(postedEntry.consensusAt, round);
    const sealed = new Map<string, BoardEntry & { commitment: string }>();
    const ranking: RankedBid[] = [];
    const revealed = new Set<string>();

    for (const e of mine) {
      const m = e.message;
      if (!m || e === postedEntry) continue;
      const t = consensusNs(e.consensusAt);
      if (m.type === "bid.sealed") {
        if (t < w.bidOpen || t >= w.bidClose) continue; // another round's
        if (m.agent !== e.payer)
          ignored.push({ sequence: e.sequence, reason: "sent by another account" });
        else if (m.agent === task.poster)
          ignored.push({ sequence: e.sequence, reason: "poster bid on own task" });
        else if (task.for && m.agent !== task.for)
          ignored.push({ sequence: e.sequence, reason: "task is a direct hire of another agent" });
        else if (sealed.has(m.agent))
          ignored.push({ sequence: e.sequence, reason: "second bid from agent" });
        else sealed.set(m.agent, { ...e, commitment: m.commitment });
      } else if (m.type === "bid.revealed") {
        if (t < w.bidClose || t >= w.revealClose) continue; // outside this round's reveal window
        const bid = sealed.get(m.agent);
        if (m.agent !== e.payer)
          ignored.push({ sequence: e.sequence, reason: "sent by another account" });
        else if (!bid) ignored.push({ sequence: e.sequence, reason: "no sealed bid this round" });
        else if (revealed.has(m.agent))
          ignored.push({ sequence: e.sequence, reason: "second reveal" });
        else if (
          !revealMatches(bid.commitment, { taskId, agent: m.agent, price: m.price, salt: m.salt })
        )
          ignored.push({ sequence: e.sequence, reason: "reveal doesn't match sealed bid" });
        else if (toMicros(m.price) <= 0n || toMicros(m.price) > budget)
          ignored.push({ sequence: e.sequence, reason: "price outside 0 to budget" });
        else {
          revealed.add(m.agent);
          ranking.push({
            agent: m.agent,
            price: m.price,
            sealedAt: bid.consensusAt,
            sealedSeq: bid.sequence,
            revealedSeq: e.sequence,
          });
        }
      }
    }

    ranking.sort((a, b) => {
      const byPrice = toMicros(a.price) - toMicros(b.price);
      if (byPrice !== 0n) return byPrice < 0n ? -1 : 1;
      return a.sealedSeq - b.sealedSeq; // tie: earliest sealed bid by consensus order
    });

    const base = {
      taskId,
      round,
      windows: w,
      budget: task.budget,
      poster: task.poster,
      ranking,
      ignored,
    };
    if (nowNs < w.bidClose) return { ...base, status: "bidding" };
    if (nowNs < w.revealClose) return { ...base, status: "revealing" };
    if (ranking.length > 0) return { ...base, status: "awarded", winner: ranking[0] };
    if (round === MAX_ROUNDS) return { ...base, status: "no-bids" };
  }
  return undefined; // not reached
}

/** Task ids on the board, in the order they were posted. */
export function postedTaskIds(entries: BoardEntry[]): string[] {
  const ids: string[] = [];
  for (const e of [...entries].sort((a, b) => a.sequence - b.sequence)) {
    if (e.message?.type === "task.posted" && !ids.includes(e.message.taskId))
      ids.push(e.message.taskId);
  }
  return ids;
}

export interface ReplayCheck {
  outcome: AuctionOutcome | undefined;
  /** The `task.awarded` the auctioneer posted, if any. */
  award?: { winner: string; price: string; sequence: number };
  /** True when the posted award is exactly what the rules give. */
  matches: boolean;
}

/** Replays a task from the topic and checks the auctioneer's posted award against it. */
export function replayTask(
  entries: BoardEntry[],
  taskId: string,
  auctioneer: string,
  nowNs: bigint,
): ReplayCheck {
  const outcome = decideAuction(entries, taskId, nowNs);
  const awardEntry = entries.find(
    (e) =>
      e.message?.type === "task.awarded" && e.message.taskId === taskId && e.payer === auctioneer,
  );
  const award =
    awardEntry?.message?.type === "task.awarded"
      ? {
          winner: awardEntry.message.winner,
          price: awardEntry.message.price,
          sequence: awardEntry.sequence,
        }
      : undefined;
  const matches =
    outcome?.status === "awarded"
      ? award?.winner === outcome.winner?.agent && award?.price === outcome.winner?.price
      : award === undefined;
  return { outcome, award, matches };
}
