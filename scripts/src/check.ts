import { join } from "node:path";
import {
  contentHash,
  loadConfig,
  newSalt,
  requireConfig,
  sealBid,
  type TopicMessage,
} from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import {
  hashscan,
  makeClient,
  networkInfo,
  publish,
  readTopic,
  signer,
  transferHbar,
  type Client,
} from "@wagewright/hedera";
import { repoRoot } from "./env.js";

/**
 * Posts one of each message type from the account that would really send it,
 * then reads every topic back from the mirror node and checks each message.
 */

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "MAIN_AGENT_ID",
  "MAIN_AGENT_KEY",
  "GATEWAY_ID",
  "GATEWAY_KEY",
  "LEDGER_AUDITOR_ID",
  "LEDGER_AUDITOR_KEY",
  "ESCROW_ID",
  "ESCROW_KEY",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
  "BOARD_TOPIC_ID",
  "REGISTRY_TOPIC_ID",
  "BOOKS_TOPIC_ID",
);
const net = networkInfo(cfg);

const main = signer(c.MAIN_AGENT_ID, c.MAIN_AGENT_KEY);
const gateway = signer(c.GATEWAY_ID, c.GATEWAY_KEY);
const auditor = signer(c.LEDGER_AUDITOR_ID, c.LEDGER_AUDITOR_KEY);
const escrow = signer(c.ESCROW_ID, c.ESCROW_KEY);
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);

const clients: Client[] = [];
function clientFor(s: ReturnType<typeof signer>): Client {
  const client = makeClient(net.network, s);
  clients.push(client);
  return client;
}

async function run() {
  const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
  const asPoster = clientFor(poster);
  const asMain = clientFor(main);
  const asEscrow = clientFor(escrow);
  const asGateway = clientFor(gateway);
  const asAuditor = clientFor(auditor);

  // A real (tiny) transfer, so every tx id in the sample messages points at something on HashScan.
  const tx = await transferHbar(asPoster, {
    from: poster,
    to: escrow.accountId,
    hbar: 0.01,
    memo: "Wagewright M2 message check",
  });

  const taskId = `check-${Date.now().toString(36)}`;
  const detailsHash = store.put("task", {
    title: "Message check",
    note: "Sample task posted by the M2 check script",
  });
  const resultHash = store.put("result", { taskId, summary: "Sample result" });
  const salt = newSalt();
  const price = "1.5";
  const deadline = new Date(Date.now() + 3600_000).toISOString();

  const posts: [Client, string, TopicMessage, ReturnType<typeof signer>["key"]?][] = [
    [
      asPoster,
      c.BOARD_TOPIC_ID,
      {
        v: 1,
        type: "task.posted",
        taskId,
        kind: "ledger-audit",
        budget: "2",
        deadline,
        poster: poster.accountId,
        detailsHash,
        escrowTx: tx,
      },
    ],
    [
      asMain,
      c.BOARD_TOPIC_ID,
      {
        v: 1,
        type: "bid.sealed",
        taskId,
        agent: main.accountId,
        commitment: sealBid({ taskId, agent: main.accountId, price, salt }),
      },
    ],
    [
      asMain,
      c.BOARD_TOPIC_ID,
      { v: 1, type: "bid.revealed", taskId, agent: main.accountId, price, salt },
    ],
    [
      asEscrow,
      c.BOARD_TOPIC_ID,
      { v: 1, type: "task.awarded", taskId, winner: main.accountId, price, refundTx: tx },
    ],
    [
      asMain,
      c.BOARD_TOPIC_ID,
      { v: 1, type: "result.submitted", taskId, agent: main.accountId, resultHash },
    ],
    [
      asEscrow,
      c.BOARD_TOPIC_ID,
      { v: 1, type: "payout.sent", taskId, to: main.accountId, amount: price, payoutTx: tx },
    ],
    [
      asGateway,
      c.BOOKS_TOPIC_ID,
      {
        v: 1,
        type: "inference.paid",
        caller: auditor.accountId,
        model: "check",
        tokensIn: 0,
        tokensOut: 0,
        cost: "0",
        tx,
        kind: "internal",
      },
      gateway.key,
    ],
    [
      asMain,
      c.BOOKS_TOPIC_ID,
      {
        v: 1,
        type: "job.booked",
        jobId: taskId,
        taskId,
        income: [{ what: "payout", amount: price, tx, kind: "external" }],
        costs: [{ what: "ledger-auditor", amount: "0.4", tx, kind: "internal" }],
        profit: "1.1",
      },
      main.key,
    ],
    [
      asMain,
      c.BOOKS_TOPIC_ID,
      { v: 1, type: "status", agent: main.accountId, balance: "0", runwayDays: 0, mode: "healthy" },
      main.key,
    ],
    [
      asAuditor,
      c.REGISTRY_TOPIC_ID,
      {
        v: 1,
        type: "agent.listed",
        agent: auditor.accountId,
        name: "auditor",
        kinds: ["ledger-audit"],
        lowestPrice: "0.4",
        profileHash: contentHash({ name: "auditor" }),
      },
    ],
  ];

  const start: Record<string, number> = {};
  for (const topic of [c.BOARD_TOPIC_ID, c.BOOKS_TOPIC_ID, c.REGISTRY_TOPIC_ID]) {
    const existing = await readTopic(net, topic, 0, 100);
    start[topic] = existing.at(-1)?.sequence ?? 0;
  }

  for (const [client, topic, msg, key] of posts) {
    const res = await publish(client, topic, msg, key);
    console.log(
      `  posted ${msg.type.padEnd(17)} #${res.sequence}  ${hashscan.transaction(net, res.txId)}`,
    );
  }

  console.log("\nReading back from the mirror node…");
  await new Promise((r) => setTimeout(r, 8000));

  let ok = 0;
  for (const [, topic, msg] of posts) {
    const entries = await readTopic(net, topic, start[topic] ?? 0, 100);
    const found = entries.find(
      (e) => e.message && JSON.stringify(e.message) === JSON.stringify(msg),
    );
    const expectedPayer = "agent" in msg ? msg.agent : undefined;
    const payerOk = !expectedPayer || found?.payer === expectedPayer;
    console.log(`  ${found && payerOk ? "ok  " : "FAIL"} ${msg.type}`);
    if (found && payerOk) ok++;
  }
  console.log(`\n${ok}/${posts.length} messages read back and valid.`);
  for (const [name, id] of [
    ["board", c.BOARD_TOPIC_ID],
    ["books", c.BOOKS_TOPIC_ID],
    ["registry", c.REGISTRY_TOPIC_ID],
  ] as const) {
    console.log(`  ${name.padEnd(9)} ${hashscan.topic(net, id)}`);
  }
  store.close();
  if (ok !== posts.length) process.exitCode = 1;
}

run()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => clients.forEach((cl) => cl.close()));
