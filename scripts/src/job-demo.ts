import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromMicros, loadConfig, requireConfig, toMicros } from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { waitForTask } from "@wagewright/board/bidder";
import {
  hashscan,
  makeClient,
  networkInfo,
  publish,
  readTopic,
  signer,
  tokenBalanceMicros,
  transferUsdc,
  type TopicEntry,
} from "@wagewright/hedera";
import { repoRoot } from "./env.js";

/**
 * One real job for the main agent on testnet. The demo poster escrows a budget and
 * posts a README review; Wagewright bids, hands it to the README Reviewer, delivers,
 * gets paid, pays the reviewer and books the profit. The script checks the books
 * entry and every balance.
 *
 *   pnpm board      (terminal 1)
 *   pnpm gateway    (terminal 2)
 *   pnpm agent      (terminal 3)
 *   pnpm job:demo [budget]
 */

const budget = fromMicros(toMicros(process.argv[2] ?? "1"));
const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "BOARD_TOPIC_ID",
  "BOOKS_TOPIC_ID",
  "ESCROW_ID",
  "BOARD_FEE_ID",
  "MAIN_AGENT_ID",
  "GATEWAY_ID",
  "README_REVIEWER_ID",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
);
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
const posterClient = makeClient(net.network, poster);
const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

const names: Record<string, string> = {
  [c.DEMO_POSTER_ID]: "demo poster",
  [c.ESCROW_ID]: "escrow",
  [c.BOARD_FEE_ID]: "board fee",
  [c.MAIN_AGENT_ID]: "Wagewright",
  [c.GATEWAY_ID]: "model gateway",
  [c.README_REVIEWER_ID]: "README Reviewer",
};

const fail = (why: string): never => {
  console.log(`\n  ${why}`);
  process.exit(1);
};

async function lastSequence(topicId: string): Promise<number> {
  let last = 0;
  for (;;) {
    const batch = await readTopic(net, topicId, last);
    if (batch.length === 0) return last;
    last = batch.at(-1)!.sequence;
    if (batch.length < 100) return last;
  }
}

/** Waits for a message on a topic about this task, from `payer`, that passes `want`. */
async function waitFor(
  topicId: string,
  after: number,
  payer: string,
  want: (e: TopicEntry) => boolean,
  timeoutMs: number,
): Promise<TopicEntry | undefined> {
  const until = Date.now() + timeoutMs;
  let last = after;
  while (Date.now() < until) {
    for (const e of await readTopic(net, topicId, last)) {
      last = e.sequence;
      if (e.payer === payer && want(e)) return e;
    }
    await sleep(1500);
  }
  return undefined;
}

const about = (taskId: string, type: string) => (e: TopicEntry) =>
  !!e.message && e.message.type === type && "taskId" in e.message && e.message.taskId === taskId;

async function balances(ids: string[]): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  for (const id of ids) out.set(id, await tokenBalanceMicros(net, id, token));
  return out;
}

async function main() {
  const have = await tokenBalanceMicros(net, poster.accountId, token);
  if (have < toMicros(budget)) {
    fail(`The demo poster ${poster.accountId} has ${fromMicros(have)} USDC and needs ${budget}.`);
  }
  const watched = Object.keys(names);
  const before = await balances(watched);

  const taskId = `job-${Date.now().toString(36)}`;
  console.log(`job demo: ${taskId}, a README review with a ${budget} USDC budget`);
  const escrowTx = await transferUsdc(posterClient, {
    tokenId: token,
    from: poster,
    to: c.ESCROW_ID,
    amount: budget,
    memo: `Wagewright escrow ${taskId}`,
  });
  console.log(`  escrowed    ${budget} USDC  ${hashscan.transaction(net, escrowTx)}`);

  const boardStart = await lastSequence(c.BOARD_TOPIC_ID);
  const booksStart = await lastSequence(c.BOOKS_TOPIC_ID);
  const readme = readFileSync(join(repoRoot(), "README.md"), "utf8").slice(0, 2500);
  const detailsHash = store.put("task", {
    title: "Check this README against the ETHGlobal submission checklist",
    readme,
  });
  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "readme-review",
    budget,
    deadline: new Date(Date.now() + 3600_000).toISOString(),
    poster: poster.accountId,
    detailsHash,
    escrowTx,
  });
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, boardStart);
  console.log("  posted      waiting for bids (about 45 s)");

  const award = await waitFor(
    c.BOARD_TOPIC_ID,
    posted.sequence,
    c.ESCROW_ID,
    about(taskId, "task.awarded"),
    120_000,
  );
  if (award?.message?.type !== "task.awarded") {
    return fail("No award within 2 min. Are `pnpm board` and `pnpm agent` running?");
  }
  const { winner, price } = award.message;
  console.log(`  awarded     ${names[winner] ?? winner} at ${price} USDC`);
  if (winner !== c.MAIN_AGENT_ID) return fail("Another agent won; run it again.");

  const result = await waitFor(
    c.BOARD_TOPIC_ID,
    award.sequence,
    c.MAIN_AGENT_ID,
    about(taskId, "result.submitted"),
    180_000,
  );
  if (result?.message?.type !== "result.submitted") {
    return fail("Wagewright didn't deliver within 3 min. Is `pnpm gateway` running?");
  }
  const body = store.get(result.message.resultHash)?.body;
  console.log("  delivered   Wagewright's result:");
  const text =
    (body && (JSON.parse(body) as { text?: string }).text) ?? "(result not in the local store)";
  for (const line of text.trim().split("\n").slice(0, 12)) console.log(`              ${line}`);

  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "result.accepted",
    taskId,
    poster: poster.accountId,
  });
  console.log("  accepted    the poster accepted the result");
  const paid = await waitFor(
    c.BOARD_TOPIC_ID,
    result.sequence,
    c.ESCROW_ID,
    about(taskId, "payout.sent"),
    90_000,
  );
  if (paid?.message?.type !== "payout.sent") return fail("The board didn't pay out within 90 s.");
  console.log(
    `  paid        ${paid.message.amount} USDC to Wagewright, change ${paid.message.refund ?? "0"} to the poster`,
  );

  const booked = await waitFor(
    c.BOOKS_TOPIC_ID,
    booksStart,
    c.MAIN_AGENT_ID,
    about(taskId, "job.booked"),
    90_000,
  );
  if (booked?.message?.type !== "job.booked")
    return fail("Wagewright didn't book the job within 90 s.");
  const job = booked.message;
  console.log("\n  Booked on the books topic:");
  for (const l of job.income) console.log(`    + ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  for (const l of job.costs) console.log(`    - ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  console.log(`    = ${job.profit.padStart(8)}  profit`);

  // Checks: the books add up, and every balance moved by what the books say.
  const sum = (lines: { amount: string }[]) => lines.reduce((s, l) => s + toMicros(l.amount), 0n);
  const fee = job.costs.find((l) => l.what.startsWith("README Reviewer"));
  const model = job.costs.find((l) => l.what === "model call");
  const checks: [string, boolean][] = [
    ["profit = income - costs", toMicros(job.profit) === sum(job.income) - sum(job.costs)],
    ["income = the board's payout", job.income[0]?.amount === paid.message.amount],
    ["the reviewer's fee is booked", !!fee],
  ];
  const expected = new Map<string, bigint>(watched.map((id) => [id, 0n]));
  expected.set(c.DEMO_POSTER_ID, -toMicros(price));
  expected.set(c.MAIN_AGENT_ID, toMicros(job.profit));
  expected.set(c.README_REVIEWER_ID, fee ? toMicros(fee.amount) : 0n);
  expected.set(c.GATEWAY_ID, model ? toMicros(model.amount) : 0n);

  let after = await balances(watched);
  for (
    let i = 0;
    i < 10 && after.get(c.README_REVIEWER_ID) === before.get(c.README_REVIEWER_ID);
    i++
  ) {
    await sleep(2000);
    after = await balances(watched);
  }
  console.log("\n  USDC balances      before      after      change   expected");
  for (const id of watched) {
    const b = before.get(id)!;
    const a = after.get(id)!;
    const want = expected.get(id)!;
    // The gateway may sell other calls meanwhile, so it only has to have grown by at least this.
    const good = id === c.GATEWAY_ID ? a - b >= want : a - b === want;
    checks.push([`${names[id]} balance`, good]);
    console.log(
      `  ${names[id]!.padEnd(16)} ${fromMicros(b).padStart(9)}  ${fromMicros(a).padStart(9)}` +
        `  ${fromMicros(a - b).padStart(9)}  ${fromMicros(want).padStart(9)} ${good ? "ok" : "WRONG"}`,
    );
  }
  const ok = checks.every(([, good]) => good);
  for (const [what, good] of checks.slice(0, 3))
    console.log(`  ${good ? "ok   " : "WRONG"} ${what}`);
  console.log(`\n  ${ok ? "PASS" : "FAIL"}: Wagewright earned ${job.profit} USDC on ${taskId}`);
  console.log(`  Books: ${hashscan.topic(net, c.BOOKS_TOPIC_ID)}`);
  console.log(`  Agent: ${hashscan.account(net, c.MAIN_AGENT_ID)}`);
  posterClient.close();
  process.exit(ok ? 0 : 1);
}

await main();
