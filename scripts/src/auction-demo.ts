import { join } from "node:path";
import { fromMicros, loadConfig, replayTask, requireConfig, toMicros } from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder, revealTime, waitForTask } from "@wagewright/board/bidder";
import {
  getAccountBalance,
  hashscan,
  makeClient,
  networkInfo,
  publish,
  readTopic,
  signer,
  transferUsdc,
} from "@wagewright/hedera";
import { repoRoot } from "./env.js";

/**
 * Runs real auctions on testnet: the demo poster escrows a budget and posts a task,
 * the three specialists seal random prices and reveal them, and once the board
 * service awards the task the award is replayed from the topic and compared.
 *
 *   pnpm board                      (terminal 1)
 *   pnpm auction:demo [rounds] [budget]
 */

const rounds = Math.max(1, Number(process.argv[2] ?? 1));
const budget = fromMicros(toMicros(process.argv[3] ?? "0.1"));

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "BOARD_TOPIC_ID",
  "ESCROW_ID",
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
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
const posterClient = makeClient(net.network, poster);
const bidders = [
  new Bidder(net, c.BOARD_TOPIC_ID, c.LEDGER_AUDITOR_ID, c.LEDGER_AUDITOR_KEY),
  new Bidder(net, c.BOARD_TOPIC_ID, c.X402_TESTER_ID, c.X402_TESTER_KEY),
  new Bidder(net, c.BOARD_TOPIC_ID, c.README_REVIEWER_ID, c.README_REVIEWER_KEY),
];
const names: Record<string, string> = {
  [c.LEDGER_AUDITOR_ID]: "Ledger Auditor",
  [c.X402_TESTER_ID]: "x402 Tester",
  [c.README_REVIEWER_ID]: "README Reviewer",
};
const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** A random price between 30% and 90% of the budget, in whole cents where possible. */
function randomPrice(): string {
  const max = toMicros(budget);
  const pct = 30 + Math.floor(Math.random() * 61);
  const micros = (max * BigInt(pct)) / 100n;
  return fromMicros(micros > 0n ? micros : 1n);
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

async function waitForAward(taskId: string, after: number, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  let last = after;
  while (Date.now() < until) {
    for (const e of await readTopic(net, c.BOARD_TOPIC_ID, last)) {
      last = e.sequence;
      if (
        e.message?.type === "task.awarded" &&
        e.message.taskId === taskId &&
        e.payer === c.ESCROW_ID
      )
        return e.message;
    }
    await sleep(1500);
  }
  return undefined;
}

async function runOnce(n: number): Promise<boolean> {
  const taskId = `demo-${Date.now().toString(36)}`;
  console.log(`\nAuction ${n} of ${rounds}: ${taskId}, budget ${budget} USDC`);

  const escrowTx = await transferUsdc(posterClient, {
    tokenId: cfg.USDC_TOKEN_ID,
    from: poster,
    to: c.ESCROW_ID,
    amount: budget,
    memo: `Wagewright escrow ${taskId}`,
  });
  console.log(`  escrowed   ${hashscan.transaction(net, escrowTx)}`);

  const startSeq = await lastSequence();
  const detailsHash = store.put("task", {
    title: "Review a README against the ETHGlobal submission checklist",
    note: "Demo task posted by pnpm auction:demo",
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
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, startSeq);
  console.log(`  posted     consensus ${posted.consensusAt}`);

  const sealed = await Promise.all(bidders.map((b) => b.seal(taskId, randomPrice())));
  for (const s of sealed) console.log(`  sealed     ${names[s.agent]} ${s.agent}`);

  await sleep(revealTime(posted.consensusAt) - Date.now());
  await Promise.all(sealed.map((s, i) => bidders[i]!.reveal(s)));
  for (const s of sealed) console.log(`  revealed   ${names[s.agent]} ${s.price} USDC`);

  const award = await waitForAward(taskId, posted.sequence);
  if (!award) {
    console.log("  no award within 60 s. Is `pnpm board` running in another terminal?");
    return false;
  }
  console.log(`  awarded    ${names[award.winner] ?? award.winner} at ${award.price} USDC`);

  // Read the whole topic again and recompute the winner from it alone.
  const entries = [];
  for (let last = 0; ;) {
    const batch = await readTopic(net, c.BOARD_TOPIC_ID, last);
    entries.push(...batch);
    if (batch.length < 100) break;
    last = batch.at(-1)!.sequence;
  }
  const check = replayTask(entries, taskId, c.ESCROW_ID, BigInt(Date.now()) * 1_000_000n);
  console.log(
    `  replay     ${check.outcome?.winner?.agent} at ${check.outcome?.winner?.price} -> ${check.matches ? "MATCH" : "MISMATCH"}`,
  );
  return check.matches;
}

async function main() {
  const balance = await getAccountBalance(net, poster.accountId);
  const usdc = BigInt(balance.tokens.find((t) => t.token_id === cfg.USDC_TOKEN_ID)?.balance ?? 0);
  const needed = toMicros(budget) * BigInt(rounds);
  if (usdc < needed) {
    console.error(
      `The demo poster ${poster.accountId} has ${fromMicros(usdc)} USDC and needs ${fromMicros(needed)}.` +
        `\nGet test USDC at https://faucet.circle.com (Hedera Testnet) for ${poster.accountId}, then run this again.`,
    );
    process.exit(1);
  }

  let matched = 0;
  for (let n = 1; n <= rounds; n++) if (await runOnce(n)) matched += 1;
  console.log(`\n${matched} of ${rounds} awards matched the replay`);
  console.log(`Board: ${hashscan.topic(net, c.BOARD_TOPIC_ID)}`);
  posterClient.close();
  bidders.forEach((b) => b.close());
  process.exit(matched === rounds ? 0 : 1);
}

await main();
