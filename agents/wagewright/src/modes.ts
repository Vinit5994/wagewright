import {
  HEALTHY_DAYS,
  LEAN_DAYS,
  MODE_RULES,
  dailySpendMicros,
  fromMicros,
  loadConfig,
  marginAfter,
  modeFor,
  priceBid,
  requireConfig,
  runwayDays,
  toMicros,
  type Mode,
} from "@wagewright/core";
import { networkInfo, readTopic, tokenBalanceMicros, type TopicEntry } from "@wagewright/hedera";
import { hiresByKind } from "./agent.js";
import { auctionResults, lastStatus, spendsOf } from "./view.js";
import { estimateCall, workRequest } from "./work.js";

// What the main agent would do at each balance, from its real spending:
//   pnpm agent:modes [--spend <USDC per day>] [--budget <USDC>]
// Reads the board and books topics and the agent's balance. Moves no money and posts nothing.

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const cfg = loadConfig();
const c = requireConfig(cfg, "MAIN_AGENT_ID", "BOARD_TOPIC_ID", "BOOKS_TOPIC_ID");
const net = networkInfo(cfg);
const me = c.MAIN_AGENT_ID;

async function readAll(topicId: string): Promise<TopicEntry[]> {
  const all: TopicEntry[] = [];
  for (;;) {
    const batch = await readTopic(net, topicId, all.at(-1)?.sequence ?? 0);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

const [board, books, balance] = await Promise.all([
  readAll(c.BOARD_TOPIC_ID),
  readAll(c.BOOKS_TOPIC_ID),
  tokenBalanceMicros(net, me, cfg.USDC_TOKEN_ID),
]);
const nowMs = Date.now();
const measured = dailySpendMicros(spendsOf(books, me), nowMs);
const spendArg = arg("--spend");
const daily = spendArg ? toMicros(spendArg) : measured;
const reserve = toMicros(cfg.AGENT_RESERVE_USDC);
const margin = marginAfter(auctionResults(board, me, BigInt(nowMs) * 1_000_000n));
const runway = runwayDays(balance, daily);
const days = (r: number) => (Number.isFinite(r) ? `${r.toFixed(1)} days` : "open-ended");

console.log(`Wagewright ${me} on ${net.network}`);
console.log(`  balance      ${fromMicros(balance)} USDC (reserve ${cfg.AGENT_RESERVE_USDC})`);
console.log(
  `  spending     ${fromMicros(measured)} USDC/day measured from the books topic` +
    (spendArg ? `, using ${spendArg}/day as asked` : ""),
);
console.log(`  runway       ${days(runway)}`);
console.log(`  mode now     ${modeFor(balance, runway, reserve)}`);
console.log(`  last posted  ${lastStatus(books, me)?.mode ?? "none yet"}`);
console.log(
  `  margin       ${margin}% from ${auctionResults(board, me, BigInt(nowMs) * 1_000_000n).length} decided auctions`,
);

if (daily === 0n) {
  console.log(
    "\n  Nothing spent yet, so the runway is open-ended and only the reserve changes the mode." +
      "\n  To see every mode, pass an assumed spend: pnpm agent:modes --spend 1",
  );
  process.exit(0);
}

// A sample job the README Reviewer can do, priced as the agent would in each mode.
const budget = arg("--budget") ?? "1";
const hire = hiresByKind(cfg as unknown as Record<string, string | undefined>).get("readme-review");
const prices = {
  inPerMTok: cfg.LLM_PRICE_IN_PER_MTOK ?? 0,
  outPerMTok: cfg.LLM_PRICE_OUT_PER_MTOK ?? 0,
};
const atRunway = (d: number) => (daily * BigInt(Math.round(d * 1000))) / 1000n;
const samples: { mode: Mode; from: string; at: bigint }[] = [
  {
    mode: "healthy",
    from: `from ${fromMicros(atRunway(HEALTHY_DAYS))}`,
    at: atRunway(HEALTHY_DAYS * 2),
  },
  {
    mode: "lean",
    from: `from ${fromMicros(atRunway(LEAN_DAYS))}`,
    at: atRunway((HEALTHY_DAYS + LEAN_DAYS) / 2),
  },
  { mode: "survival", from: `above ${fromMicros(reserve)}`, at: atRunway(LEAN_DAYS / 2) },
  { mode: "paused", from: `${fromMicros(reserve)} or less`, at: reserve },
];

console.log(`\n  Each mode at ${fromMicros(daily)} USDC/day, with a ${budget} USDC README review:`);
console.log("  mode       balance            runway      margin  tokens  bid");
for (const s of samples) {
  const at = s.at > reserve || s.mode === "paused" ? s.at : reserve + 1n;
  const r = runwayDays(at, daily);
  const mode = modeFor(at, r, reserve);
  const rules = MODE_RULES[mode];
  const plan = hire
    ? priceBid(
        budget,
        {
          specialistFee: hire.fee,
          inference: estimateCall(
            workRequest("readme-review", "sample", undefined, rules.maxTokens || 400),
            prices,
            cfg.GATEWAY_MARGIN,
          ),
          hederaFees: "0.002",
        },
        margin,
        rules,
      )
    : undefined;
  const note = mode === s.mode ? "" : `  (the reserve covers this range, so ${mode})`;
  console.log(
    `  ${s.mode.padEnd(10)} ${s.from.padEnd(18)} ${days(r).padEnd(11)} ${String(plan?.margin === Infinity ? "-" : `${plan?.margin}%`).padEnd(7)} ${String(rules.maxTokens).padEnd(7)} ${plan?.bid ? `${plan.bid} USDC` : `skip: ${plan?.skip ?? "no README Reviewer"}`}${note}`,
  );
}
