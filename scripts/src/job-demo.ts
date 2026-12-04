import { join } from "node:path";
import { fromMicros, gatewayUrl, loadConfig, requireConfig, toMicros } from "@wagewright/core";
import type { Report } from "@wagewright/specialists";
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
 * posts a task; Wagewright bids, hires the specialist, checks the result, delivers,
 * gets paid, pays the specialist and books the profit. The script checks the books
 * entry and every balance, the specialist's own spending included.
 *
 *   pnpm board          (terminal 1)
 *   pnpm gateway        (terminal 2)
 *   pnpm specialists    (terminal 3)
 *   pnpm agent          (terminal 4)
 *   pnpm job:demo [readme|audit|x402] [budget] [--repo owner/name] [--account 0.0.x] [--fund]
 *
 * A specialist pays for its model calls before it is paid its fee, so it needs a little
 * USDC of its own. --fund moves 0.2 test USDC from the demo poster to it first when it
 * has less than 0.05.
 *
 * readme  the README Reviewer checks a public GitHub README
 * audit   the Ledger Auditor checks an account against the prize's rules (Wagewright's own by default)
 * x402    the x402 Tester pays and checks our own model gateway's x402 endpoint
 */

type Kind = "readme" | "audit" | "x402";
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const fund = args.includes("--fund") ? (args.splice(args.indexOf("--fund"), 1), true) : false;
const repo = flag("--repo") ?? "hiero-ledger/hiero-sdk-js";
const auditAccount = flag("--account");
const which = (args[0] ?? "readme") as Kind;
if (!["readme", "audit", "x402"].includes(which)) {
  console.error(
    "Usage: pnpm job:demo [readme|audit|x402] [budget] [--repo owner/name] [--account 0.0.x]",
  );
  process.exit(1);
}
const budget = fromMicros(toMicros(args[1] ?? "1"));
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
  "LEDGER_AUDITOR_ID",
  "X402_TESTER_ID",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
);
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
const posterClient = makeClient(net.network, poster);
const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

const JOBS = {
  readme: {
    kind: "readme-review" as const,
    worker: c.README_REVIEWER_ID,
    role: "README Reviewer",
    title: `Check the README of ${repo} against a hackathon submission checklist`,
    details: () => ({ repo }),
  },
  audit: {
    kind: "ledger-audit" as const,
    worker: c.LEDGER_AUDITOR_ID,
    role: "Ledger Auditor",
    title: "Check this account against the Most Profitable Agent rules",
    details: () => ({ account: auditAccount ?? c.MAIN_AGENT_ID, days: 7 }),
  },
  x402: {
    kind: "x402-test" as const,
    worker: c.X402_TESTER_ID,
    role: "x402 Tester",
    title: "Pay and check the model gateway's x402 endpoint",
    details: () => ({
      url: `${gatewayUrl(cfg)}/v1/messages`,
      method: "POST",
      body: {
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        max_tokens: 16,
      },
      maxPrice: "0.01",
    }),
  },
};
const job = JOBS[which];

const names: Record<string, string> = {
  [c.DEMO_POSTER_ID]: "demo poster",
  [c.ESCROW_ID]: "escrow",
  [c.BOARD_FEE_ID]: "board fee",
  [c.MAIN_AGENT_ID]: "Wagewright",
  [c.GATEWAY_ID]: "model gateway",
  [job.worker]: job.role,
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
  const float = await tokenBalanceMicros(net, job.worker, token);
  if (float < 50_000n) {
    if (!fund) {
      fail(
        `The ${job.role} ${job.worker} has ${fromMicros(float)} USDC and pays for its own model calls.` +
          ` Run again with --fund to move 0.2 test USDC from the demo poster to it.`,
      );
    }
    const tx = await transferUsdc(posterClient, {
      tokenId: token,
      from: poster,
      to: job.worker,
      amount: "0.2",
      memo: `Wagewright float ${job.role}`,
    });
    console.log(`funded the ${job.role} with 0.2 USDC  ${hashscan.transaction(net, tx)}`);
    for (let i = 0; i < 10 && (await tokenBalanceMicros(net, job.worker, token)) === float; i++) {
      await sleep(2000);
    }
  }
  const watched = Object.keys(names);
  const before = await balances(watched);
  const startedAt = Math.floor(Date.now() / 1000) - 5;

  const taskId = `${which}-${Date.now().toString(36)}`;
  console.log(`job demo: ${taskId}, ${job.kind} with a ${budget} USDC budget`);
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
  const detailsHash = store.put("task", { title: job.title, ...job.details() });
  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: job.kind,
    budget,
    deadline: new Date(Date.now() + 3600_000).toISOString(),
    poster: poster.accountId,
    detailsHash,
    escrowTx,
  });
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, boardStart);
  console.log("  posted      waiting for bids (about 55 s)");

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
    return fail(
      "Wagewright didn't deliver within 3 min. Are `pnpm gateway` and `pnpm specialists` running?",
    );
  }
  const body = store.get(result.message.resultHash)?.body;
  if (!body) return fail("The result isn't in the local details store.");
  const report = JSON.parse(body) as Report;
  console.log(`  delivered   the ${report.by}'s report on ${report.subject}: ${report.verdict}`);
  for (const ch of report.checks) {
    console.log(`              ${ch.status.padEnd(8)} ${ch.label}: ${ch.detail}`);
  }
  for (const line of report.summary.split("\n").filter(Boolean).slice(0, 8)) {
    console.log(`              ${line}`);
  }
  for (const sp of report.spend) console.log(`              spent ${sp.amount} USDC on ${sp.what}`);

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
  const entry = booked.message;
  console.log("\n  Booked on the books topic:");
  for (const l of entry.income) console.log(`    + ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  for (const l of entry.costs) console.log(`    - ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  console.log(`    = ${entry.profit.padStart(8)}  profit`);

  // Checks: the books add up, and every balance moved by what the books say.
  const sum = (lines: { amount: string }[]) => lines.reduce((s, l) => s + toMicros(l.amount), 0n);
  const fee = entry.costs.find((l) => l.what === `${job.role} fee`);
  const spent = report.spend.reduce((s, l) => s + toMicros(l.amount), 0n);
  const checks: [string, boolean][] = [
    ["profit = income - costs", toMicros(entry.profit) === sum(entry.income) - sum(entry.costs)],
    ["income = the board's payout", entry.income[0]?.amount === paid.message.amount],
    [`the ${job.role}'s fee is booked`, !!fee],
  ];
  const expected = new Map<string, bigint>(watched.map((id) => [id, 0n]));
  expected.set(c.DEMO_POSTER_ID, -toMicros(price));
  expected.set(c.MAIN_AGENT_ID, toMicros(entry.profit));
  // The specialist earns its fee and pays its own model calls (and, for x402, the endpoint).
  expected.set(job.worker, (fee ? toMicros(fee.amount) : 0n) - spent);
  expected.set(c.GATEWAY_ID, spent);

  let after = await balances(watched);
  for (let i = 0; i < 10 && after.get(c.MAIN_AGENT_ID) === before.get(c.MAIN_AGENT_ID); i++) {
    await sleep(2000);
    after = await balances(watched);
  }
  console.log("\n  USDC balances      before      after      change   expected");
  for (const id of watched) {
    const b = before.get(id)!;
    const a = after.get(id)!;
    const want = expected.get(id)!;
    // Every payment here goes to our gateway; it may sell other calls meanwhile, so it only
    // has to have grown by at least this.
    const good = id === c.GATEWAY_ID ? a - b >= want : a - b === want;
    checks.push([`${names[id]} balance`, good]);
    console.log(
      `  ${names[id]!.padEnd(16)} ${fromMicros(b).padStart(9)}  ${fromMicros(a).padStart(9)}` +
        `  ${fromMicros(a - b).padStart(9)}  ${fromMicros(want).padStart(9)} ${good ? "ok" : "WRONG"}`,
    );
  }
  const workerGood = after.get(job.worker)! - before.get(job.worker)! === expected.get(job.worker);
  if (!workerGood) await listPayments(job.worker, names[job.worker]!, startedAt);
  const ok = checks.every(([, good]) => good);
  for (const [what, good] of checks.slice(0, 3))
    console.log(`  ${good ? "ok   " : "WRONG"} ${what}`);
  console.log(`\n  ${ok ? "PASS" : "FAIL"}: Wagewright earned ${entry.profit} USDC on ${taskId}`);
  console.log(`  Books: ${hashscan.topic(net, c.BOOKS_TOPIC_ID)}`);
  console.log(`  Agent: ${hashscan.account(net, c.MAIN_AGENT_ID)}`);
  posterClient.close();
  process.exit(ok ? 0 : 1);
}

/** Every USDC payment an account made since the demo started, to explain a balance that's off. */
async function listPayments(account: string, name: string, sinceSec: number) {
  type Tx = {
    transaction_id: string;
    memo_base64?: string;
    token_transfers?: { token_id: string; account: string; amount: number }[];
  };
  const url =
    `${net.mirrorNodeUrl}/api/v1/transactions?account.id=${account}` +
    `&timestamp=gt:${sinceSec}&order=asc&limit=50`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const { transactions = [] } = (await res.json()) as { transactions?: Tx[] };
    console.log(`\n  USDC the ${name} paid during the demo:`);
    for (const tx of transactions) {
      const usdc = (tx.token_transfers ?? []).filter((t) => t.token_id === cfg.USDC_TOKEN_ID);
      const out = usdc.find((t) => t.account === account && t.amount < 0);
      if (!out) continue;
      const to = usdc.find((t) => t.amount > 0)?.account ?? "?";
      const toName = names[to] ?? to;
      console.log(
        `    ${fromMicros(BigInt(-out.amount)).padStart(9)} to ${toName}  ${tx.transaction_id}`,
      );
    }
  } catch (err) {
    console.log(`  (couldn't list the ${name}'s payments: ${String(err)})`);
  }
}

await main();
