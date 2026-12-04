import { decideAuction, consensusNs, type BoardEntry, type RankedBid } from "./auction.js";
import { fromMicros, toMicros } from "./money.js";

/**
 * What happens to a task's escrow after the auction. Like the auction, this is
 * worked out from board topic entries and consensus times alone, so anyone can
 * check that the board paid, refunded or reassigned when the rules said to.
 *
 * The poster's budget sits in escrow from posting. When the task is settled, one
 * transfer pays the winner its price minus the board fee and returns the unspent
 * budget to the poster. If nobody bids, or nobody delivers by the deadline, the
 * whole budget goes back.
 */

/** The poster has this long after a result to accept or dispute it; silence counts as acceptance. */
export const DISPUTE_WINDOW_MS = 10 * 60_000;
/** Board fee on listed (outside) agents' winnings, in basis points. Our own agents pay none. */
export const BOARD_FEE_BPS = 1000n;

export interface SettlementOptions {
  /** Board account; only its awards, payouts and expiries count. */
  auctioneer: string;
  /** Latest time the mirror node is known to have caught up to. */
  nowNs: bigint;
  /** Our own agents, which pay no board fee. */
  houseAgents: ReadonlySet<string>;
  disputeWindowMs?: number;
}

export interface Assignment {
  agent: string;
  price: string;
  /** Sequence of the `task.awarded` that assigned it. */
  awardSeq: number;
  deadlineNs: bigint;
}

export interface PayoutPlan {
  winner: string;
  price: string;
  /** Board fee kept from the price. */
  fee: string;
  /** What the winner receives: price minus fee. */
  winnerGets: string;
  /** Unspent budget back to the poster: budget minus price. */
  refund: string;
  poster: string;
  /** Why the payout is due. */
  because: "accepted" | "no-dispute";
}

export type Settlement =
  | { state: "auction" }
  | { state: "award-due"; next: RankedBid }
  | { state: "working"; assignee: Assignment }
  | { state: "in-review"; assignee: Assignment; resultSeq: number; reviewEndsNs: bigint }
  | { state: "disputed"; assignee: Assignment; resultSeq: number; reason: string }
  | { state: "payout-due"; assignee: Assignment; payout: PayoutPlan }
  | { state: "reassign-due"; assignee: Assignment; next: RankedBid }
  | {
      state: "refund-due";
      reason: "no-bids" | "missed-deadline";
      refund: string;
      poster: string;
    }
  | { state: "paid"; payoutSeq: number }
  | { state: "expired"; expirySeq: number };

export type SettlementState = Settlement["state"];

/** Board fee for a price: 10% (rounded down to a micro-USDC) unless the winner is one of ours. */
export function boardFee(price: string, winner: string, houseAgents: ReadonlySet<string>): string {
  if (houseAgents.has(winner)) return "0";
  return fromMicros((toMicros(price) * BOARD_FEE_BPS) / 10_000n);
}

export function payoutPlan(
  budget: string,
  poster: string,
  winner: string,
  price: string,
  houseAgents: ReadonlySet<string>,
  because: PayoutPlan["because"],
): PayoutPlan {
  const fee = boardFee(price, winner, houseAgents);
  return {
    winner,
    price,
    fee,
    winnerGets: fromMicros(toMicros(price) - toMicros(fee)),
    refund: fromMicros(toMicros(budget) - toMicros(price)),
    poster,
    because,
  };
}

const ns = (ms: number) => BigInt(ms) * 1_000_000n;

/**
 * Works out where a task's money stands and what the board should do next.
 * Returns undefined when the topic has no valid `task.posted` for the id.
 */
export function settleTask(
  entries: BoardEntry[],
  taskId: string,
  opts: SettlementOptions,
): Settlement | undefined {
  const outcome = decideAuction(entries, taskId, opts.nowNs);
  if (!outcome) return undefined;

  const mine = entries
    .filter((e) => e.message && "taskId" in e.message && e.message.taskId === taskId)
    .sort((a, b) => a.sequence - b.sequence);
  const byBoard = mine.filter((e) => e.payer === opts.auctioneer);

  const paid = byBoard.find((e) => e.message?.type === "payout.sent");
  if (paid) return { state: "paid", payoutSeq: paid.sequence };
  const expired = byBoard.find((e) => e.message?.type === "task.expired");
  if (expired) return { state: "expired", expirySeq: expired.sequence };

  if (outcome.status === "bidding" || outcome.status === "revealing") return { state: "auction" };
  if (outcome.status === "no-bids") {
    return {
      state: "refund-due",
      reason: "no-bids",
      refund: outcome.budget,
      poster: outcome.poster,
    };
  }

  const posted = mine.find(
    (e) => e.message?.type === "task.posted" && e.message.poster === e.payer,
  );
  if (posted?.message?.type !== "task.posted") return undefined;
  const postedNs = consensusNs(posted.consensusAt);
  const firstDeadlineNs = BigInt(Date.parse(posted.message.deadline)) * 1_000_000n;
  const workNs = firstDeadlineNs > postedNs ? firstDeadlineNs - postedNs : 0n;

  // Awards go down the ranking in order: the winner, then each next bidder that takes over.
  const awards = byBoard.filter((e) => e.message?.type === "task.awarded");
  const ranking = outcome.ranking;
  if (awards.length === 0) return { state: "award-due", next: ranking[0]! };

  const lastAward = awards.at(-1)!;
  if (lastAward.message?.type !== "task.awarded") return undefined;
  const awardNs = consensusNs(lastAward.consensusAt);
  const assignee: Assignment = {
    agent: lastAward.message.winner,
    price: lastAward.message.price,
    awardSeq: lastAward.sequence,
    deadlineNs: awards.length === 1 ? firstDeadlineNs : awardNs + workNs,
  };

  // The assignee's first result after its award and before its deadline counts.
  const result = mine.find(
    (e) =>
      e.message?.type === "result.submitted" &&
      e.message.agent === assignee.agent &&
      e.payer === assignee.agent &&
      e.sequence > lastAward.sequence &&
      consensusNs(e.consensusAt) <= assignee.deadlineNs,
  );

  if (!result) {
    if (opts.nowNs <= assignee.deadlineNs) return { state: "working", assignee };
    const awarded = new Set(
      awards.map((a) => (a.message?.type === "task.awarded" ? a.message.winner : "")),
    );
    const next = ranking.find((r) => !awarded.has(r.agent));
    if (next) return { state: "reassign-due", assignee, next };
    return {
      state: "refund-due",
      reason: "missed-deadline",
      refund: outcome.budget,
      poster: outcome.poster,
    };
  }

  // The poster's first answer to the result decides it.
  const answer = mine.find(
    (e) =>
      (e.message?.type === "result.accepted" || e.message?.type === "result.disputed") &&
      e.message.poster === outcome.poster &&
      e.payer === outcome.poster &&
      e.sequence > result.sequence,
  );
  const plan = (because: PayoutPlan["because"]) =>
    payoutPlan(
      outcome.budget,
      outcome.poster,
      assignee.agent,
      assignee.price,
      opts.houseAgents,
      because,
    );

  if (answer?.message?.type === "result.accepted") {
    return { state: "payout-due", assignee, payout: plan("accepted") };
  }
  const reviewEndsNs =
    consensusNs(result.consensusAt) + ns(opts.disputeWindowMs ?? DISPUTE_WINDOW_MS);
  if (
    answer?.message?.type === "result.disputed" &&
    consensusNs(answer.consensusAt) <= reviewEndsNs
  ) {
    return {
      state: "disputed",
      assignee,
      resultSeq: result.sequence,
      reason: answer.message.reason,
    };
  }
  if (opts.nowNs <= reviewEndsNs) {
    return { state: "in-review", assignee, resultSeq: result.sequence, reviewEndsNs };
  }
  return { state: "payout-due", assignee, payout: plan("no-dispute") };
}

/** One transaction as the mirror node returns it from /api/v1/transactions/{id}. */
export interface MirrorTransaction {
  result: string;
  consensus_timestamp?: string;
  token_transfers?: { token_id: string; account: string; amount: number | string }[];
}

/**
 * Checks that a task's escrow transfer really moved the budget from the poster
 * to the escrow account. Returns null when it did, or the reason it doesn't count.
 */
export function checkEscrow(
  tx: MirrorTransaction | undefined,
  expect: { poster: string; escrow: string; tokenId: string; budget: string },
): string | null {
  if (!tx) return "escrow transaction not found";
  if (tx.result !== "SUCCESS") return `escrow transaction ${tx.result}`;
  const moved = (account: string) =>
    (tx.token_transfers ?? [])
      .filter((t) => t.token_id === expect.tokenId && t.account === account)
      .reduce((sum, t) => sum + BigInt(t.amount), 0n);
  const budget = toMicros(expect.budget);
  if (moved(expect.escrow) < budget) return "escrow received less than the budget";
  if (moved(expect.poster) > -budget) return "escrow wasn't paid by the poster";
  return null;
}

/** "0.0.5@1700000000.000000001" -> "0.0.5-1700000000-000000001", the mirror node's form. */
export function mirrorTxId(txId: string): string {
  const [account, time = ""] = txId.split("@");
  const [sec, nanos = "0"] = time.split(".");
  return `${account}-${sec}-${nanos.padStart(9, "0")}`;
}
