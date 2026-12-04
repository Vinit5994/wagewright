import { join } from "node:path";
import { FLEET, fromMicros, loadConfig, requireConfig, toMicros } from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder, revealTime, waitForTask, type SealedBid } from "@wagewright/board/bidder";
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
 * Runs one task through escrow on testnet, from posting to payout or refund, and
 * checks every balance change against the rules.
 *
 *   pnpm board                                (terminal 1)
 *   pnpm settle:demo [payout|reassign|refund] [budget]
 *
 * payout    the lowest bidder delivers, the poster accepts, the board pays out
 * reassign  the winner stays silent past a 2-minute deadline; the next bidder delivers
 * refund    nobody bids; after two rounds the board refunds the whole budget
 */

type Mode = "payout" | "reassign" | "refund";
const mode = (process.argv[2] ?? "payout") as Mode;
if (!["payout", "reassign", "refund"].includes(mode)) {
  console.error("Usage: pnpm settle:demo [payout|reassign|refund] [budget]");
  process.exit(1);
}
const budget = fromMicros(toMicros(process.argv[3] ?? "0.1"));

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "BOARD_TOPIC_ID",
  "ESCROW_ID",
  "BOARD_FEE_ID",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
  "LEDGER_AUDITOR_ID",
  "LEDGER_AUDITOR_KEY",
  "X402_TESTER_ID",
  "X402_TESTER_KEY",
  "README_REVIEWER_ID",
  "README_REVIEWER_KEY",
);
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
const posterClient = makeClient(net.network, poster);
const house = new Set(
  FLEET.map((m) => cfg[`${m.envPrefix}_ID`]).filter((id): id is string => !!id),
);

const names: Record<string, string> = {
  [c.DEMO_POSTER_ID]: "demo poster",
  [c.ESCROW_ID]: "escrow",
  [c.BOARD_FEE_ID]: "board fee",
  [c.LEDGER_AUDITOR_ID]: "Ledger Auditor",
  [c.X402_TESTER_ID]: "x402 Tester",
  [c.README_REVIEWER_ID]: "README Reviewer",
};
const bidders = [
  new Bidder(net, c.BOARD_TOPIC_ID, c.LEDGER_AUDITOR_ID, c.LEDGER_AUDITOR_KEY),
  new Bidder(net, c.BOARD_TOPIC_ID, c.X402_TESTER_ID, c.X402_TESTER_KEY),
  new Bidder(net, c.BOARD_TOPIC_ID, c.README_REVIEWER_ID, c.README_REVIEWER_KEY),
];
// An outside agent bids lowest when there is one, so the 10% board fee shows.
const outsider =
  cfg.DEMO_OUTSIDER_ID && cfg.DEMO_OUTSIDER_KEY
    ? new Bidder(net, c.BOARD_TOPIC_ID, cfg.DEMO_OUTSIDER_ID, cfg.DEMO_OUTSIDER_KEY)
    : undefined;
if (outsider) {
  names[outsider.agent] = "outside agent";
  bidders.unshift(outsider);
}

const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const name = (id: string) => `${names[id] ?? id} ${id}`;

/** Prices: the outsider at 40% of budget, our specialists between 50% and 90%. */
function priceFor(b: Bidder): string {
  const pct = b === outsider ? 40 : 50 + Math.floor(Math.random() * 41);
  return fromMicros((toMicros(budget) * BigInt(pct)) / 100n);
}

async function lastSequence(): Promise<number> {
  let last = 0;
  for (;;) {
    const batch = await readTopic(net, c.BOARD_TOPIC_ID, last);
    if (batch.length === 0) return last;
    last = batch.at(-1)!.sequence;
    if (batch.length < 100) return last;
  }
}

/** Waits for the board's next message on this task that passes `want`. */
async function waitForBoard(
  taskId: string,
  after: number,
  want: (e: TopicEntry) => boolean,
  timeoutMs: number,
): Promise<TopicEntry | undefined> {
  const until = Date.now() + timeoutMs;
  let last = after;
  while (Date.now() < until) {
    for (const e of await readTopic(net, c.BOARD_TOPIC_ID, last)) {
      last = e.sequence;
      const m = e.message;
      if (m && "taskId" in m && m.taskId === taskId && e.payer === c.ESCROW_ID && want(e)) return e;
    }
    await sleep(1500);
  }
  return undefined;
}

async function balances(ids: string[]): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  for (const id of ids) out.set(id, await tokenBalanceMicros(net, id, token));
  return out;
}

const fail = (why: string): never => {
  console.log(`\n  ${why}`);
  process.exit(1);
};

async function main() {
  const have = await tokenBalanceMicros(net, poster.accountId, token);
  if (have < toMicros(budget)) {
    fail(
      `The demo poster ${poster.accountId} has ${fromMicros(have)} USDC and needs ${budget}.` +
        ` Get test USDC at https://faucet.circle.com (Hedera Testnet) for ${poster.accountId}.`,
    );
  }

  const watched = [c.DEMO_POSTER_ID, c.ESCROW_ID, c.BOARD_FEE_ID, ...bidders.map((b) => b.agent)];
  const before = await balances(watched);

  const taskId = `${mode}-${Date.now().toString(36)}`;
  const deadlineMs = mode === "reassign" ? 120_000 : 3600_000;
  console.log(`${mode} demo: ${taskId}, budget ${budget} USDC`);

  const escrowTx = await transferUsdc(posterClient, {
    tokenId: token,
    from: poster,
    to: c.ESCROW_ID,
    amount: budget,
    memo: `Wagewright escrow ${taskId}`,
  });
  console.log(`  escrowed    ${budget} USDC  ${hashscan.transaction(net, escrowTx)}`);

  const startSeq = await lastSequence();
  const detailsHash = store.put("task", {
    title: "Check a README against the ETHGlobal submission checklist",
    note: `Posted by pnpm settle:demo ${mode}`,
  });
  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "readme-review",
    budget,
    deadline: new Date(Date.now() + deadlineMs).toISOString(),
    poster: poster.accountId,
    detailsHash,
    escrowTx,
  });
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, startSeq);
  console.log(`  posted      deadline in ${deadlineMs / 60_000} min`);

  let closing: TopicEntry | undefined;
  if (mode === "refund") {
    console.log("  no bids     waiting two empty rounds (about 90 s)");
    closing = await waitForBoard(
      taskId,
      posted.sequence,
      (e) => e.message?.type === "task.expired",
      180_000,
    );
  } else {
    const sealed: SealedBid[] = await Promise.all(bidders.map((b) => b.seal(taskId, priceFor(b))));
    await sleep(revealTime(posted.consensusAt) - Date.now());
    await Promise.all(sealed.map((s, i) => bidders[i]!.reveal(s)));
    for (const s of sealed) console.log(`  bid         ${name(s.agent)}  ${s.price} USDC`);

    const award = await waitForBoard(
      taskId,
      posted.sequence,
      (e) => e.message?.type === "task.awarded",
      60_000,
    );
    if (award?.message?.type !== "task.awarded") {
      return fail("No award within 60 s. Is `pnpm board` running in another terminal?");
    }
    let assignee = award.message.winner;
    let after = award.sequence;
    console.log(`  awarded     ${name(assignee)} at ${award.message.price} USDC`);

    if (mode === "reassign") {
      console.log(`  silent      ${names[assignee]} doesn't deliver; waiting for the deadline`);
      const moved = await waitForBoard(
        taskId,
        after,
        (e) => e.message?.type === "task.awarded",
        deadlineMs + 90_000,
      );
      if (moved?.message?.type !== "task.awarded") return fail("The task was never reassigned.");
      assignee = moved.message.winner;
      after = moved.sequence;
      console.log(`  reassigned  ${name(assignee)} at ${moved.message.price} USDC`);
    }

    const worker = bidders.find((b) => b.agent === assignee)!;
    const resultHash = store.put("result", {
      taskId,
      verdict: "README covers setup, architecture and the demo link",
    });
    await worker.submit(taskId, resultHash);
    console.log(`  delivered   ${names[assignee]} posted its result`);
    await publish(posterClient, c.BOARD_TOPIC_ID, {
      v: 1,
      type: "result.accepted",
      taskId,
      poster: poster.accountId,
    });
    console.log("  accepted    the poster accepted the result");
    closing = await waitForBoard(taskId, after, (e) => e.message?.type === "payout.sent", 90_000);
  }

  const m = closing?.message;
  if (m?.type !== "payout.sent" && m?.type !== "task.expired") {
    return fail("The board didn't settle the task. Check the `pnpm board` terminal.");
  }
  const tx = m.type === "payout.sent" ? m.payoutTx : m.refundTx;
  console.log(
    m.type === "payout.sent"
      ? `  paid        ${m.amount} to ${names[m.to]}, fee ${m.fee ?? "0"}, change ${m.refund ?? "0"} to the poster`
      : `  refunded    ${m.refund} USDC to the poster (${m.reason})`,
  );
  console.log(`              ${hashscan.transaction(net, tx)}`);

  // What each balance should have moved by, from the rules alone.
  const expected = new Map<string, bigint>(watched.map((id) => [id, 0n]));
  const add = (id: string, d: bigint) => expected.set(id, (expected.get(id) ?? 0n) + d);
  if (m.type === "payout.sent") {
    const price = toMicros(m.amount) + toMicros(m.fee ?? "0");
    const fee = house.has(m.to) ? 0n : (price * 1000n) / 10_000n;
    add(c.DEMO_POSTER_ID, -price);
    add(m.to, price - fee);
    add(c.BOARD_FEE_ID, fee);
  }

  // Give the mirror node a moment to show the new balances.
  let after = await balances(watched);
  for (let i = 0; i < 10 && after.get(c.ESCROW_ID) !== before.get(c.ESCROW_ID); i++) {
    await sleep(2000);
    after = await balances(watched);
  }

  console.log("\n  USDC balances      before      after      change   expected");
  let ok = true;
  for (const id of watched) {
    const b = before.get(id)!;
    const a = after.get(id)!;
    const want = expected.get(id)!;
    const good = a - b === want;
    ok &&= good;
    console.log(
      `  ${(names[id] ?? id).padEnd(16)} ${fromMicros(b).padStart(9)}  ${fromMicros(a).padStart(9)}` +
        `  ${fromMicros(a - b).padStart(9)}  ${fromMicros(want).padStart(9)} ${good ? "ok" : "WRONG"}`,
    );
  }
  console.log(`\n  ${ok ? "PASS" : "FAIL"}: every balance moved as the rules say`);
  console.log(`  Board: ${hashscan.topic(net, c.BOARD_TOPIC_ID)}`);
  console.log(`  Escrow: ${hashscan.account(net, c.ESCROW_ID)}`);
  posterClient.close();
  bidders.forEach((b) => b.close());
  process.exit(ok ? 0 : 1);
}

await main();
