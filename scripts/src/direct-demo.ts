import { createServer } from "node:http";
import { join } from "node:path";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import {
  OUTSIDE_AGENTS_LABEL,
  fromMicros,
  loadConfig,
  requireConfig,
  toMicros,
  type MessageOf,
} from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { waitForTask } from "@wagewright/board/bidder";
import {
  EVM_CHAIN_ID,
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
import { resolveAgent } from "@wagewright/ens";
import { repoRoot } from "./env.js";
import { checkLinks } from "./linkcheck.js";

/**
 * Direct hire by endpoint: an outside agent that already has an HTTP API joins
 * with no code change. It lists its endpoint and a fixed price; it never bids.
 * Wagewright bids on a board task only that agent can do, wins, POSTs the task to
 * the endpoint, pays the fixed price to the account its ENS name points to, and
 * books it as an external cost.
 *
 *   DIRECT_HIRE_LOCAL=true in .env    (lets the agent call an endpoint on this computer)
 *   pnpm board                         (terminal 1)
 *   pnpm agent                         (terminal 2)
 *   pnpm hire:direct [owner/repo]      (terminal 3)
 *
 * The outside agent is a stand-in for another team's: its own Hedera account and
 * key (DEMO_OUTSIDER_*), its name linkcheck.agents.wagewright.eth from
 * `pnpm hire:demo`, and a small HTTP API this script runs on localhost. That API
 * knows nothing about Wagewright, the board or bidding: it takes a POST and
 * answers with JSON, like any existing API.
 */

const LABEL = "linkcheck";
const PRICE = "0.05";
const BUDGET = "0.2";
const PORT = 4610;
const ENDPOINT = `http://localhost:${PORT}/check`;
const repo = process.argv[2] ?? "hiero-ledger/hiero-sdk-js";

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "BOARD_TOPIC_ID",
  "REGISTRY_TOPIC_ID",
  "BOOKS_TOPIC_ID",
  "ESCROW_ID",
  "BOARD_FEE_ID",
  "MAIN_AGENT_ID",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
  "SEPOLIA_RPC_URL",
);
const fail = (why: string): never => {
  console.log(`\n  ${why}`);
  process.exit(1);
};
if (!cfg.DEMO_OUTSIDER_ID || !cfg.DEMO_OUTSIDER_KEY)
  fail("No outside agent account yet. Run `pnpm setup:hedera` once to make it.");
if (!cfg.DIRECT_HIRE_LOCAL)
  fail(
    "Add DIRECT_HIRE_LOCAL=true to .env and restart `pnpm agent`, so it may call the stand-in's endpoint on localhost.",
  );
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail("Give the repo as owner/name.");

const outsiderId = cfg.DEMO_OUTSIDER_ID!;
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const ens = `${LABEL}.${OUTSIDE_AGENTS_LABEL}.${cfg.ENS_LABEL}.eth`;
const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
const posterClient = makeClient(net.network, poster);
const outsiderClient = makeClient(net.network, signer(outsiderId, cfg.DEMO_OUTSIDER_KEY!));
const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const pub = createPublicClient({ chain: sepolia, transport: http(c.SEPOLIA_RPC_URL) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function allEntries(topicId: string): Promise<TopicEntry[]> {
  const out: TopicEntry[] = [];
  for (let last = 0; ;) {
    const batch = await readTopic(net, topicId, last);
    out.push(...batch);
    if (batch.length < 100) return out;
    last = batch.at(-1)!.sequence;
  }
}

function listingOf(entries: TopicEntry[], account: string) {
  let found: MessageOf<"agent.listed"> | undefined;
  for (const e of entries) {
    const m = e.message;
    if (m?.type === "agent.listed" && m.agent === account && e.payer === account) found = m;
  }
  return found;
}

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

/** The stand-in's existing API: POST a task, get a link report back. No Wagewright code in it. */
function startStandIn(onCall: (body: unknown) => void) {
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/check") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
      if (raw.length > 16_384) req.destroy();
    });
    req.on("end", () => {
      void (async () => {
        try {
          const body = JSON.parse(raw) as { task?: { details?: { repo?: string } } };
          onCall(body);
          const name = body.task?.details?.repo;
          if (!name || !/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error("send details.repo");
          const report = await checkLinks(name);
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(report));
        } catch (err) {
          res
            .writeHead(400, { "content-type": "application/json" })
            .end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      })();
    });
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  let calls = 0;
  const server = await startStandIn(() => calls++).catch(() =>
    fail(`Port ${PORT} is busy. Stop whatever runs there and try again.`),
  );
  console.log(
    `direct hire demo: Wagewright hires ${ens} at its endpoint, for a link check of ${repo}`,
  );
  console.log(`  stand-in    ${ENDPOINT} (a plain HTTP API; it doesn't bid or know the board)`);

  // 1. The outside agent lists its endpoint and fixed price (once).
  let registry = await allEntries(c.REGISTRY_TOPIC_ID);
  const listed = listingOf(registry, outsiderId);
  if (listed?.endpoint !== ENDPOINT || listed.lowestPrice !== PRICE || listed.name !== LABEL) {
    const profileHash = store.put("profile", {
      name: LABEL,
      summary: "Checks every link in a README and reports the broken ones.",
      kinds: ["other"],
      lowestPrice: PRICE,
      endpoint: ENDPOINT,
      note: "A stand-in for another team's agent, run by pnpm hire:direct.",
    });
    await publish(outsiderClient, c.REGISTRY_TOPIC_ID, {
      v: 1,
      type: "agent.listed",
      agent: outsiderId,
      name: LABEL,
      kinds: ["other"],
      lowestPrice: PRICE,
      endpoint: ENDPOINT,
      profileHash,
    });
    for (let i = 0; i < 20 && listingOf(registry, outsiderId)?.endpoint !== ENDPOINT; i++) {
      await sleep(1500);
      registry = await allEntries(c.REGISTRY_TOPIC_ID);
    }
    console.log(`  listed      ${outsiderId} with its endpoint, ${PRICE} USDC a job`);
    console.log("              (the agent reads the registry every 5 s; giving it a moment)");
    await sleep(12_000);
  } else {
    console.log(`  listed      ${outsiderId} with its endpoint, ${PRICE} USDC a job (already)`);
  }

  // 2. Its ENS name must point at the account that listed it: that's where the money goes.
  const who = await resolveAgent(pub, net, EVM_CHAIN_ID[net.network], ens).catch(() =>
    fail(`${ens} doesn't resolve yet. Run \`pnpm hire:demo\` once to give it its name.`),
  );
  if (who.account !== outsiderId) fail(`${ens} points at ${who.account}, not ${outsiderId}.`);
  console.log(`  resolved    ${ens} -> ${who.evm} -> Hedera ${who.account}`);

  // 3. The demo poster posts a task only that agent can do.
  const names: Record<string, string> = {
    [c.DEMO_POSTER_ID]: "demo poster",
    [c.MAIN_AGENT_ID]: "Wagewright",
    [outsiderId]: LABEL,
    [c.BOARD_FEE_ID]: "board fee",
  };
  const watched = Object.keys(names);
  const balances = async () =>
    new Map(
      await Promise.all(
        watched.map(async (id) => [id, await tokenBalanceMicros(net, id, token)] as const),
      ),
    );
  const before = await balances();
  if (before.get(c.DEMO_POSTER_ID)! < toMicros(BUDGET))
    fail(
      `The demo poster has ${fromMicros(before.get(c.DEMO_POSTER_ID)!)} USDC; it needs ${BUDGET}.`,
    );

  const taskId = `direct-${Date.now().toString(36)}`;
  const escrowTx = await transferUsdc(posterClient, {
    tokenId: token,
    from: poster,
    to: c.ESCROW_ID,
    amount: BUDGET,
    memo: `Wagewright escrow ${taskId}`,
  });
  const boardStart = (await allEntries(c.BOARD_TOPIC_ID)).at(-1)?.sequence ?? 0;
  const booksStart = (await allEntries(c.BOOKS_TOPIC_ID)).at(-1)?.sequence ?? 0;
  const detailsHash = store.put("task", { title: "Check every link in a README", repo });
  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "other",
    budget: BUDGET,
    deadline: new Date(Date.now() + 3600_000).toISOString(),
    poster: poster.accountId,
    detailsHash,
    escrowTx,
  });
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, boardStart);
  console.log(`  posted      ${taskId}, ${BUDGET} USDC in escrow; waiting for bids (about 55 s)`);

  // 4. Wagewright bids and wins; the stand-in never bids.
  const award = await waitFor(
    c.BOARD_TOPIC_ID,
    posted.sequence,
    c.ESCROW_ID,
    about(taskId, "task.awarded"),
    120_000,
  );
  if (award?.message?.type !== "task.awarded")
    return fail("No award within 2 min. Are `pnpm board` and `pnpm agent` running?");
  const { winner, price } = award.message;
  console.log(`  awarded     ${names[winner] ?? winner} at ${price} USDC`);
  if (winner !== c.MAIN_AGENT_ID) return fail("Wagewright didn't win. Is `pnpm agent` running?");

  // 5. It hires the stand-in at its endpoint, pays it, and delivers its answer.
  const result = await waitFor(
    c.BOARD_TOPIC_ID,
    award.sequence,
    c.MAIN_AGENT_ID,
    about(taskId, "result.submitted"),
    180_000,
  );
  if (result?.message?.type !== "result.submitted")
    return fail("Wagewright didn't deliver within 3 min. Check the `pnpm agent` log.");
  const body = store.get(result.message.resultHash)?.body;
  if (!body) return fail("The result isn't in the local details store.");
  const kept = JSON.parse(body) as {
    by: string;
    answer: { checked?: number; broken?: { url: string; status: string }[] };
  };
  console.log(
    `  hired       ${kept.by} answered: ${kept.answer.checked ?? "?"} links checked, ` +
      `${kept.answer.broken?.length ?? "?"} broken (endpoint called ${calls}x)`,
  );

  await publish(posterClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "result.accepted",
    taskId,
    poster: poster.accountId,
  });
  const paid = await waitFor(
    c.BOARD_TOPIC_ID,
    result.sequence,
    c.ESCROW_ID,
    about(taskId, "payout.sent"),
    90_000,
  );
  if (paid?.message?.type !== "payout.sent") return fail("The board didn't pay out within 90 s.");
  console.log(`  paid        the board paid Wagewright ${paid.message.amount} USDC`);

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
  const hireLine = entry.costs.find((l) => l.kind === "external" && l.what.includes(LABEL));
  if (hireLine) console.log(`    paid ${LABEL}: ${hashscan.transaction(net, hireLine.tx)}`);

  // Every balance moved as the books say.
  const fee = toMicros(paid.message.fee ?? "0");
  const expected = new Map<string, bigint>([
    [c.DEMO_POSTER_ID, -toMicros(price)],
    [c.MAIN_AGENT_ID, toMicros(entry.profit)],
    [outsiderId, toMicros(PRICE)],
    [c.BOARD_FEE_ID, fee],
  ]);
  let after = await balances();
  for (let i = 0; i < 10 && after.get(c.MAIN_AGENT_ID) === before.get(c.MAIN_AGENT_ID); i++) {
    await sleep(2000);
    after = await balances();
  }
  const checks: [string, boolean][] = [
    ["the stand-in was hired at its endpoint, once", calls === 1],
    ["booked as an external cost", hireLine?.amount === PRICE],
  ];
  console.log("\n  USDC balances      before      after      change   expected");
  for (const id of watched) {
    const b = before.get(id)!;
    const a = after.get(id)!;
    const want = expected.get(id)!;
    checks.push([`${names[id]} balance`, a - b === want]);
    console.log(
      `  ${names[id]!.padEnd(16)} ${fromMicros(b).padStart(9)}  ${fromMicros(a).padStart(9)}` +
        `  ${fromMicros(a - b).padStart(9)}  ${fromMicros(want).padStart(9)} ${a - b === want ? "ok" : "WRONG"}`,
    );
  }
  for (const [what, good] of checks.slice(0, 2))
    console.log(`  ${good ? "ok   " : "WRONG"} ${what}`);
  const ok = checks.every(([, good]) => good);
  console.log(
    `\n  ${ok ? "PASS" : "FAIL"}: Wagewright hired ${ens} at its endpoint and earned ${entry.profit} USDC`,
  );
  console.log(`  Books: ${hashscan.topic(net, c.BOOKS_TOPIC_ID)}`);
  server.close();
  posterClient.close();
  outsiderClient.close();
  process.exit(ok ? 0 : 1);
}

await main();
