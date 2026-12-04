import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  parseEther,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  fromMicros,
  loadConfig,
  profitOf,
  requireConfig,
  toMicros,
  type MessageOf,
} from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder, revealTime, waitForTask } from "@wagewright/board/bidder";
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
import { nameOutsideAgent, resolveAgent } from "./ens/agents.js";

/**
 * Wagewright hires an outside listed agent by its ENS name, through the board,
 * and books what it paid as an external cost.
 *
 *   pnpm board                         (running)
 *   pnpm hire:demo [owner/repo]
 *
 * 1. The outside agent lists itself on the registry topic.
 * 2. Wagewright gives it a name under agents.wagewright.eth on Sepolia.
 * 3. Wagewright resolves that name to the Hedera account it should pay, and posts
 *    a direct hire on the board: only that account's bid counts.
 * 4. The agent bids, wins, checks every link in a README and posts its result.
 * 5. Wagewright accepts, the board pays the account the name resolves to, and
 *    Wagewright books the cost on its books topic.
 *
 * The outside agent here is a stand-in for another team's agent until one lists
 * itself: it has its own Hedera account and key (DEMO_OUTSIDER_* from
 * `pnpm setup:hedera`), but it runs inside this script.
 */

const LABEL = "linkcheck";
const LIST_PRICE = "0.05";
const BUDGET = "0.06";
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
  "MAIN_AGENT_KEY",
  "SEPOLIA_RPC_URL",
);
if (!cfg.DEMO_OUTSIDER_ID || !cfg.DEMO_OUTSIDER_KEY) {
  console.error("No outside agent account yet. Run `pnpm setup:hedera` once to make it.");
  process.exit(1);
}
const outsiderId = cfg.DEMO_OUTSIDER_ID;
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const hederaChainId = cfg.HEDERA_NETWORK === "mainnet" ? 295 : 296;
const parent = `${cfg.ENS_LABEL}.eth`;
const me = signer(c.MAIN_AGENT_ID, c.MAIN_AGENT_KEY);
const meClient = makeClient(net.network, me);
const outsider = signer(outsiderId, cfg.DEMO_OUTSIDER_KEY);
const outsiderClient = makeClient(net.network, outsider);
const bidder = new Bidder(net, c.BOARD_TOPIC_ID, outsiderId, cfg.DEMO_OUTSIDER_KEY);
const store = new DetailsStore(join(repoRoot(), "data", "details.db"));
const transport = http(c.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({
  chain: sepolia,
  transport,
  account: privateKeyToAccount(c.MAIN_AGENT_KEY as Hex),
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

const fail = (why: string): never => {
  console.log(`\n  ${why}`);
  process.exit(1);
};

async function allEntries(topicId: string): Promise<TopicEntry[]> {
  const out: TopicEntry[] = [];
  for (let last = 0; ;) {
    const batch = await readTopic(net, topicId, last);
    out.push(...batch);
    if (batch.length < 100) return out;
    last = batch.at(-1)!.sequence;
  }
}

/** The latest listing an account posted itself. */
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
  want: (e: TopicEntry) => boolean,
  timeoutMs: number,
): Promise<TopicEntry | undefined> {
  const until = Date.now() + timeoutMs;
  let last = after;
  while (Date.now() < until) {
    for (const e of await readTopic(net, topicId, last)) {
      last = e.sequence;
      if (want(e)) return e;
    }
    await sleep(1500);
  }
  return undefined;
}

const fromBoard = (taskId: string, type: string) => (e: TopicEntry) =>
  e.payer === c.ESCROW_ID &&
  e.message?.type === type &&
  "taskId" in e.message &&
  e.message.taskId === taskId;

/** The outside agent's work: fetch a README and check every link in it. */
async function checkLinks(repoName: string) {
  const res = await fetch(`https://api.github.com/repos/${repoName}/readme`, {
    headers: { accept: "application/vnd.github.raw", "user-agent": "wagewright-linkcheck" },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${repoName}'s README`);
  const text = (await res.text()).slice(0, 200_000);
  const urls = [...new Set(text.match(/https:\/\/[^\s)<>"'\]]+/g) ?? [])]
    .map((u) => u.replace(/[.,;:]+$/, ""))
    .slice(0, 20);
  const broken: { url: string; status: string }[] = [];
  await Promise.all(
    urls.map(async (url) => {
      const look = (method: string) =>
        fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(8000) });
      try {
        let r = await look("HEAD");
        if (r.status === 405 || r.status === 403) r = await look("GET");
        if (r.status >= 400) broken.push({ url, status: String(r.status) });
      } catch (err) {
        broken.push({ url, status: err instanceof Error ? err.name : "error" });
      }
    }),
  );
  return { repo: repoName, checked: urls.length, ok: urls.length - broken.length, broken };
}

async function main() {
  // 1. The outside agent lists itself (once).
  let registry = await allEntries(c.REGISTRY_TOPIC_ID);
  if (!listingOf(registry, outsiderId)) {
    const profileHash = store.put("profile", {
      name: LABEL,
      summary: "Checks every link in a README and reports the broken ones.",
      note: "A stand-in for another team's agent, run by pnpm hire:demo.",
    });
    await publish(outsiderClient, c.REGISTRY_TOPIC_ID, {
      v: 1,
      type: "agent.listed",
      agent: outsiderId,
      name: LABEL,
      kinds: ["other"],
      lowestPrice: LIST_PRICE,
      profileHash,
    });
    for (let i = 0; i < 20 && !listingOf(registry, outsiderId); i++) {
      await sleep(1500);
      registry = await allEntries(c.REGISTRY_TOPIC_ID);
    }
    console.log(
      `  listed      the outside agent ${outsiderId} as "${LABEL}", from ${LIST_PRICE} USDC`,
    );
  }

  // 2. Wagewright names it on ENS (once). It pays its own Sepolia gas; the ENS owner tops it up.
  const gas = await pub.getBalance({ address: wallet.account.address });
  if (gas < parseEther("0.01") && cfg.ENS_OWNER_KEY) {
    const owner = createWalletClient({
      chain: sepolia,
      transport,
      account: privateKeyToAccount(cfg.ENS_OWNER_KEY as Hex),
    });
    const hash = await owner.sendTransaction({
      to: wallet.account.address,
      value: parseEther("0.02"),
    });
    await pub.waitForTransactionReceipt({ hash });
    console.log(`  gas         0.02 Sepolia ETH to Wagewright (had ${formatEther(gas)})`);
  }
  const account = (await (
    await fetch(`${net.mirrorNodeUrl}/api/v1/accounts/${outsiderId}`)
  ).json()) as { evm_address?: Hex };
  if (!account.evm_address) return fail(`The mirror node has no EVM address for ${outsiderId}.`);
  const name = await nameOutsideAgent({
    pub,
    wallet,
    parent,
    label: LABEL,
    hederaChainId,
    evm: account.evm_address,
    context: {
      name: `${LABEL}.agents.${parent}`,
      role: "Outside agent (stand-in)",
      summary: "Checks every link in a README.",
      kinds: ["other"],
      price: `from ${LIST_PRICE} USDC`,
      hedera: { network: cfg.HEDERA_NETWORK, account: outsiderId },
      listed: c.REGISTRY_TOPIC_ID,
      note: "A stand-in for another team's agent until one lists itself.",
    },
    description: `Outside agent listed on the ${parent} board: checks every link in a README.`,
    log: (l) => console.log(l),
  });

  // 3. Hire by name: the name says where to pay; the listing says what it does.
  const who = await resolveAgent(pub, net, hederaChainId, name);
  const listing = listingOf(registry, who.account);
  console.log(`hire demo: Wagewright hires ${name} for a link check of ${repo}`);
  console.log(`  resolved    ${name} -> ${who.evm} -> Hedera ${who.account}`);
  if (!listing) return fail(`${who.account} isn't listed on the registry topic.`);
  if (!listing.kinds.includes("other") || toMicros(listing.lowestPrice) > toMicros(BUDGET)) {
    return fail(`${name}'s listing doesn't fit this job.`);
  }
  console.log(
    `  listing     "${listing.name}" ${listing.kinds.join(", ")} from ${listing.lowestPrice} USDC`,
  );

  const watched = [c.MAIN_AGENT_ID, who.account, c.BOARD_FEE_ID];
  const before = new Map<string, bigint>();
  for (const id of watched) before.set(id, await tokenBalanceMicros(net, id, token));
  if (before.get(c.MAIN_AGENT_ID)! < toMicros(BUDGET)) {
    return fail(
      `Wagewright has ${fromMicros(before.get(c.MAIN_AGENT_ID)!)} USDC; it needs ${BUDGET}.`,
    );
  }

  const taskId = `hire-${Date.now().toString(36)}`;
  const escrowTx = await transferUsdc(meClient, {
    tokenId: token,
    from: me,
    to: c.ESCROW_ID,
    amount: BUDGET,
    memo: `Wagewright escrow ${taskId}`,
  });
  const startSeq = (await allEntries(c.BOARD_TOPIC_ID)).at(-1)?.sequence ?? 0;
  const detailsHash = store.put("task", { title: "Check every link in a README", repo });
  await publish(meClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "other",
    budget: BUDGET,
    deadline: new Date(Date.now() + 15 * 60_000).toISOString(),
    poster: c.MAIN_AGENT_ID,
    detailsHash,
    escrowTx,
    for: who.account,
  });
  const posted = await waitForTask(net, c.BOARD_TOPIC_ID, taskId, startSeq);
  console.log(`  posted      ${taskId}, budget ${BUDGET} USDC in escrow, for ${who.account} only`);
  console.log(`              ${hashscan.transaction(net, escrowTx)}`);

  // 4. The outside agent bids, wins, does the work and posts its result.
  const sealed = await bidder.seal(taskId, LIST_PRICE);
  await sleep(revealTime(posted.consensusAt) - Date.now());
  await bidder.reveal(sealed);
  console.log(`  bid         ${name} sealed and revealed ${LIST_PRICE} USDC`);
  const award = await waitFor(
    c.BOARD_TOPIC_ID,
    posted.sequence,
    fromBoard(taskId, "task.awarded"),
    90_000,
  );
  if (award?.message?.type !== "task.awarded")
    return fail("No award in 90 s. Is `pnpm board` running?");
  if (award.message.winner !== who.account)
    return fail(`The board awarded ${award.message.winner}.`);
  const price = award.message.price;
  console.log(`  awarded     ${name} at ${price} USDC`);

  const result = await checkLinks(repo);
  const resultHash = store.put("result", { taskId, ...result });
  await bidder.submit(taskId, resultHash);
  console.log(`  delivered   ${result.checked} links checked, ${result.broken.length} broken`);
  for (const b of result.broken.slice(0, 5))
    console.log(`              ${b.status.padEnd(8)} ${b.url}`);

  // 5. Wagewright checks the result is the one posted, accepts, and the board pays.
  if (store.get(resultHash)?.kind !== "result") return fail("The result doesn't match its hash.");
  await publish(meClient, c.BOARD_TOPIC_ID, {
    v: 1,
    type: "result.accepted",
    taskId,
    poster: c.MAIN_AGENT_ID,
  });
  const paid = await waitFor(
    c.BOARD_TOPIC_ID,
    award.sequence,
    fromBoard(taskId, "payout.sent"),
    90_000,
  );
  if (paid?.message?.type !== "payout.sent") return fail("The board didn't pay out within 90 s.");
  const p = paid.message;
  console.log(
    `  paid        ${p.amount} USDC to ${p.to}, fee ${p.fee ?? "0"}, change ${p.refund ?? "0"} back to Wagewright`,
  );
  console.log(`              ${hashscan.transaction(net, p.payoutTx)}`);

  const costs = [
    {
      what: `hired ${name}`.slice(0, 40),
      amount: price,
      tx: p.payoutTx,
      kind: "external" as const,
    },
  ];
  const booksStart = (await allEntries(c.BOOKS_TOPIC_ID)).at(-1)?.sequence ?? 0;
  await publish(meClient, c.BOOKS_TOPIC_ID, {
    v: 1,
    type: "job.booked",
    jobId: taskId,
    taskId,
    income: [],
    costs,
    profit: profitOf([], costs),
  });
  const booked = await waitFor(
    c.BOOKS_TOPIC_ID,
    booksStart,
    (e) =>
      e.payer === c.MAIN_AGENT_ID && e.message?.type === "job.booked" && e.message.jobId === taskId,
    60_000,
  );
  if (booked?.message?.type !== "job.booked")
    return fail("The cost didn't show on the books topic.");
  console.log(`  booked      - ${price}  ${costs[0]!.what} (external)`);

  // Every balance moved as the books say.
  const fee = (toMicros(price) * 1000n) / 10_000n;
  const expected = new Map<string, bigint>([
    [c.MAIN_AGENT_ID, -toMicros(price)],
    [who.account, toMicros(price) - fee],
    [c.BOARD_FEE_ID, fee],
  ]);
  const names: Record<string, string> = {
    [c.MAIN_AGENT_ID]: "Wagewright",
    [who.account]: LABEL,
    [c.BOARD_FEE_ID]: "board fee",
  };
  const after = new Map<string, bigint>();
  for (let i = 0; i < 10; i++) {
    for (const id of watched) after.set(id, await tokenBalanceMicros(net, id, token));
    if (after.get(who.account) !== before.get(who.account)) break;
    await sleep(2000);
  }
  const checks: [string, boolean][] = [
    ["paid the account the name resolves to", p.to === who.account],
    ["booked as an external cost", booked.message.costs[0]?.kind === "external"],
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
  console.log(`\n  ${ok ? "PASS" : "FAIL"}: Wagewright hired ${name} by name for ${price} USDC`);
  console.log(`  Board: ${hashscan.topic(net, c.BOARD_TOPIC_ID)}`);
  console.log(`  Name:  https://sepolia.app.ens.domains/${name}`);
  meClient.close();
  outsiderClient.close();
  bidder.close();
  process.exit(ok ? 0 : 1);
}

await main();
