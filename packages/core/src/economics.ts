import { fromMicros, toMicros } from "./money.js";
import type { BookLine, Mode } from "./messages.js";

/**
 * Wagewright's economics: how it prices a bid, how its margin moves with wins and
 * losses, how long its money lasts, and which mode that puts it in. Pure functions,
 * so the same numbers can be worked out again from the topics.
 */

/** Margin in whole percentage points. */
export const START_MARGIN = 30;
export const MIN_MARGIN = 10;
export const MAX_MARGIN = 60;
/** A job is skipped when the budget doesn't cover cost plus this much. */
export const SKIP_BELOW_MARGIN = 10;

/** Runway thresholds in days. */
export const HEALTHY_DAYS = 7;
export const LEAN_DAYS = 3;

export interface ModeRules {
  mode: Mode;
  /** Points added to the margin. */
  marginBonus: number;
  /** Jobs that can't earn at least this margin are skipped. */
  minMargin: number;
  /** Cap on the agent's own model calls per job. */
  maxTokens: number;
  /** Whether it may buy outside inputs (other agents, x402 checks). */
  outsideInputs: boolean;
  bidding: boolean;
}

export const MODE_RULES: Record<Mode, ModeRules> = {
  healthy: {
    mode: "healthy",
    marginBonus: 0,
    minMargin: SKIP_BELOW_MARGIN,
    maxTokens: 1500,
    outsideInputs: true,
    bidding: true,
  },
  lean: {
    mode: "lean",
    marginBonus: 10,
    minMargin: 20,
    maxTokens: 800,
    outsideInputs: true,
    bidding: true,
  },
  survival: {
    mode: "survival",
    marginBonus: 0,
    minMargin: 40,
    maxTokens: 400,
    outsideInputs: false,
    bidding: true,
  },
  paused: {
    mode: "paused",
    marginBonus: 0,
    minMargin: Infinity,
    maxTokens: 0,
    outsideInputs: false,
    bidding: false,
  },
};

/** How a finished auction went for the agent, oldest first. */
export type AuctionResult = "win" | "loss";

/**
 * Margin after a run of auctions: starts at 30, drops 5 after each loss (not below 10),
 * and rises 5 after every three wins in a row (not above 60).
 */
export function marginAfter(results: AuctionResult[]): number {
  let margin = START_MARGIN;
  let streak = 0;
  for (const r of results) {
    if (r === "loss") {
      margin = Math.max(MIN_MARGIN, margin - 5);
      streak = 0;
    } else if (++streak === 3) {
      margin = Math.min(MAX_MARGIN, margin + 5);
      streak = 0;
    }
  }
  return margin;
}

/** A spend, for runway: when it happened and how much, in micro-USDC. */
export interface Spend {
  atMs: number;
  micros: bigint;
}

/**
 * Average daily spend over the last `windowDays`, counted from the first spend in the
 * window so a new agent isn't flattered by empty days it didn't exist for (at least 1 day).
 */
export function dailySpendMicros(spends: Spend[], nowMs: number, windowDays = 7): bigint {
  const DAY = 86_400_000;
  const inWindow = spends.filter((s) => s.atMs > nowMs - windowDays * DAY && s.atMs <= nowMs);
  if (inWindow.length === 0) return 0n;
  const first = Math.min(...inWindow.map((s) => s.atMs));
  const days = Math.max(1, (nowMs - first) / DAY);
  const total = inWindow.reduce((sum, s) => sum + s.micros, 0n);
  return (total * 1000n) / BigInt(Math.round(days * 1000));
}

/** Days the balance lasts at the daily spend; Infinity when nothing is being spent. */
export function runwayDays(balanceMicros: bigint, dailyMicros: bigint): number {
  if (dailyMicros <= 0n) return Infinity;
  return Number((balanceMicros * 1000n) / dailyMicros) / 1000;
}

/** Mode for a balance and runway. At or below the reserve the agent pauses. */
export function modeFor(balanceMicros: bigint, runway: number, reserveMicros: bigint): Mode {
  if (balanceMicros <= reserveMicros) return "paused";
  if (runway >= HEALTHY_DAYS) return "healthy";
  if (runway >= LEAN_DAYS) return "lean";
  return "survival";
}

export interface JobCosts {
  /** What the specialist charges for this kind of job. */
  specialistFee: string;
  /** Expected model spend through the gateway. */
  inference: string;
  /** Expected Hedera fees (bids, result, payments), in USDC. */
  hederaFees: string;
  /** Outside inputs bought for the job. */
  outside?: string;
}

export interface BidPlan {
  cost: string;
  /** Margin used, in points. */
  margin: number;
  bid?: string;
  /** Set when the agent should not bid, with why. */
  skip?: string;
}

/**
 * Prices a job. The floor is cost × (1 + margin); on top of it the agent asks for a
 * share of the budget left over, (margin − 10) points of it, so a bigger budget gets a
 * higher bid. Losses lower the margin and the share with it (none at 10%), wins raise
 * both. Never above the budget. Skips when the
 * budget can't cover cost plus the mode's minimum margin, when the agent is paused,
 * or when the job needs outside inputs the mode doesn't allow.
 */
export function priceBid(
  budget: string,
  costs: JobCosts,
  baseMargin: number,
  rules: ModeRules,
): BidPlan {
  const costMicros =
    toMicros(costs.specialistFee) +
    toMicros(costs.inference) +
    toMicros(costs.hederaFees) +
    toMicros(costs.outside ?? "0");
  const cost = fromMicros(costMicros);
  const margin = Math.max(baseMargin + rules.marginBonus, rules.minMargin);
  if (!rules.bidding) return { cost, margin, skip: "paused at the reserve" };
  if (!rules.outsideInputs && toMicros(costs.outside ?? "0") > 0n) {
    return { cost, margin, skip: `needs outside inputs, not allowed in ${rules.mode} mode` };
  }
  const budgetMicros = toMicros(budget);
  const floor = (costMicros * BigInt(100 + rules.minMargin)) / 100n;
  if (budgetMicros < floor) {
    return { cost, margin, skip: `budget ${budget} under cost ${cost} + ${rules.minMargin}%` };
  }
  const costPlus = (costMicros * BigInt(100 + margin)) / 100n;
  const room = budgetMicros > costPlus ? budgetMicros - costPlus : 0n;
  const share = BigInt(Math.max(0, margin - MIN_MARGIN));
  const wanted = costPlus + (room * share) / 100n;
  const bid = wanted < budgetMicros ? wanted : budgetMicros;
  return { cost, margin, bid: fromMicros(bid > 0n ? bid : 1n) };
}

/** Profit of a job: income minus costs, as the signed decimal `job.booked` carries. */
export function profitOf(income: BookLine[], costs: BookLine[]): string {
  const sum = (lines: BookLine[]) => lines.reduce((s, l) => s + toMicros(l.amount), 0n);
  return fromMicros(sum(income) - sum(costs));
}
