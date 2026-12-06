import { fileURLToPath } from "node:url";
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import {
  FLEET,
  MODE_RULES,
  OUTSIDE_AGENTS_LABEL,
  facilitatorUrl,
  loadConfig,
  requireConfig,
  salesUrl,
  specialistsUrl,
  toMicros,
  type BoardEntry,
  type TaskKind,
} from "@wagewright/core";
import { payingFetch, paymentTerms, settlementOf } from "@wagewright/gateway/client";
import { resolveAgent } from "@wagewright/ens";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder } from "@wagewright/board/bidder";
import { SPECIALISTS, type Report } from "@wagewright/specialists";
import {
  EVM_CHAIN_ID,
  findTransactionByMemo,
  getAccountBalance,
  hashscan,
  makeClient,
  networkInfo,
  publish,
  quoteUsdcForHbar,
  signer,
  subscribe,
  swapUsdcForHbar,
  tokenBalanceMicros,
  transferUsdc,
} from "@wagewright/hedera";
import { Wagewright, hiresByKind, type AgentDeps } from "./agent.js";
import { bookSale, offersFrom } from "./checks.js";
import { GasKeeper } from "./gas.js";
import { createSales } from "./sales.js";
import { directHires, hireByEndpoint } from "./direct.js";
import { AgentState } from "./state.js";
import type { Job } from "./view.js";

// Wagewright, the main agent:  pnpm agent
// Bids on board tasks its specialists can do, hires them for the work, checks it, delivers,
// pays them once the board pays it, and books each job's profit. It also sells the same
// checks directly over x402, with no auction.

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "MAIN_AGENT_ID",
  "MAIN_AGENT_KEY",
  "ESCROW_ID",
  "BOARD_TOPIC_ID",
  "BOOKS_TOPIC_ID",
);
const net = networkInfo(cfg);
const me = signer(c.MAIN_AGENT_ID, c.MAIN_AGENT_KEY);
const client = makeClient(net.network, me);
const bidder = new Bidder(net, c.BOARD_TOPIC_ID, c.MAIN_AGENT_ID, c.MAIN_AGENT_KEY);
// The repo's data folder, from src/ or dist/.
const data = (file: string) => fileURLToPath(new URL(`../../../data/${file}`, import.meta.url));
const details = new DetailsStore(data("details.db"));
const state = new AgentState(data("agent-state.json"));
const specialists = specialistsUrl(cfg);

/** Calls the specialists' service on localhost. */
async function callSpecialists<T>(route: "estimate" | "solve", body: unknown): Promise<T> {
  const res = await fetch(`${specialists}/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(route === "solve" ? 180_000 : 15_000),
  });
  if (!res.ok)
    throw new Error(`specialists ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

const hire = <T>(route: "estimate" | "solve", job: Job, maxTokens: number, attempt = 1) =>
  callSpecialists<T>(route, {
    taskId: job.task.taskId,
    kind: job.task.kind,
    budget: job.task.budget,
    detailsHash: job.task.detailsHash,
    maxTokens,
    attempt,
  });

/** Reads a stored report back and runs the specialist's checklist on it. */
function review(kind: TaskKind, resultHash: string): { report?: Report; problems: string[] } {
  const stored = details.get(resultHash);
  const checklist = SPECIALISTS[kind]?.checklist;
  if (!stored || !checklist) return { problems: ["result not found"] };
  const report = JSON.parse(stored.body) as Report;
  return { report, problems: checklist(report) };
}

const ids = cfg as unknown as Record<string, string | undefined>;
const hires = hiresByKind(ids);
const ours = new Set(
  [
    ...FLEET.map((m) => ids[`${m.envPrefix}_ID`]),
    cfg.DEMO_POSTER_ID,
    cfg.ESCROW_ID,
    ...cfg.OWN_ACCOUNTS,
  ].filter((id): id is string => !!id),
);

// Outside agents listed with an endpoint: hired directly for kinds the team doesn't do.
const registry: BoardEntry[] = [];
const covered = new Set(hires.keys());
const outsideParent = `${OUTSIDE_AGENTS_LABEL}.${cfg.ENS_LABEL}.eth`;
const sepoliaClient = cfg.SEPOLIA_RPC_URL
  ? (createPublicClient({ chain: sepolia, transport: http(cfg.SEPOLIA_RPC_URL) }) as PublicClient)
  : undefined;
/** How long a name check holds: short, so a changed listing is seen soon. */
const NAME_CHECK_TTL_MS = 2 * 60_000;
const nameChecks = new Map<
  string,
  { at: number; account?: string; endpoint?: string; error?: string }
>();

const deps: AgentDeps = {
  follow: (topic, onEntry) =>
    subscribe(net, topic === "board" ? c.BOARD_TOPIC_ID : c.BOOKS_TOPIC_ID, 0, onEntry, {
      intervalMs: 1500,
      onError: (err) => console.log(`mirror (${topic}): ${String(err)}`),
    }),
  seal: (taskId, price) => bidder.seal(taskId, price),
  reveal: (bid) => bidder.reveal(bid),
  submit: (taskId, hash) => bidder.submit(taskId, hash),
  // With a balance override the status would carry a made-up balance, so it stays local.
  postBooks: async (msg) => {
    if (cfg.AGENT_BALANCE_OVERRIDE && msg.type === "status") {
      console.log(`  (balance override: status for ${msg.mode} mode not posted)`);
      return { sequence: 0 };
    }
    return publish(client, c.BOOKS_TOPIC_ID, msg);
  },
  balanceMicros: async () =>
    cfg.AGENT_BALANCE_OVERRIDE
      ? toMicros(cfg.AGENT_BALANCE_OVERRIDE)
      : tokenBalanceMicros(net, me.accountId, cfg.USDC_TOKEN_ID),
  assess: async (job, maxTokens) => {
    const est = await hire<{ ok: boolean; reason?: string; outside?: string }>(
      "estimate",
      job,
      maxTokens,
    );
    return est.ok
      ? { ok: true, outside: est.outside ?? "0" }
      : { ok: false, reason: est.reason ?? "can't do it" };
  },
  work: async (job, _hire, maxTokens, attempt) => {
    const solved = await hire<{ resultHash: string }>("solve", job, maxTokens, attempt);
    // The main agent's own check: read the report back and run the specialist's checklist.
    return {
      resultHash: solved.resultHash,
      problems: review(job.task.kind, solved.resultHash).problems,
    };
  },
  checkName: async (h) => {
    if (!h.ens) return { ok: false, reason: "it has no ENS name" };
    if (!sepoliaClient)
      return { ok: false, reason: ".env has no SEPOLIA_RPC_URL to check its name" };
    let seen = nameChecks.get(h.ens);
    if (!seen || Date.now() - seen.at > NAME_CHECK_TTL_MS) {
      try {
        const who = await resolveAgent(sepoliaClient, net, EVM_CHAIN_ID[net.network], h.ens);
        seen = { at: Date.now(), account: who.account, endpoint: who.endpoint };
      } catch (err) {
        seen = { at: Date.now(), error: err instanceof Error ? err.message : String(err) };
      }
      nameChecks.set(h.ens, seen);
    }
    if (seen.account !== h.agent)
      return {
        ok: false,
        reason: seen.account
          ? `${h.ens} points at ${seen.account}, not ${h.agent}`
          : (seen.error ?? "its name doesn't resolve"),
      };
    // The name's endpoint record, when it has one, must be the endpoint we'd call.
    if (seen.endpoint && h.endpoint && seen.endpoint !== h.endpoint)
      return { ok: false, reason: `${h.ens} lists ${seen.endpoint}, not ${h.endpoint}` };
    return { ok: true, outside: h.fee };
  },
  hireEndpoint: (job, h) =>
    hireByEndpoint(job, h, {
      details: (j) => {
        const stored = details.get(j.task.detailsHash);
        if (!stored) return { detailsHash: j.task.detailsHash };
        try {
          return JSON.parse(stored.body) as unknown;
        } catch {
          return stored.body;
        }
      },
      fetch,
      payingFetch: (max, payTo) =>
        payingFetch(
          { network: net.network, accountId: me.accountId, key: c.MAIN_AGENT_KEY },
          { maxPerPayment: max, payTo, asset: cfg.USDC_TOKEN_ID },
        ),
      terms: (res, body) =>
        paymentTerms(res, body)?.accepts.map((a) => ({
          amount: String(a.amount ?? ""),
          payTo: String(a.payTo ?? ""),
          asset: String(a.asset ?? ""),
          network: String(a.network ?? ""),
        })),
      settledTx: (res) => settlementOf(res)?.tx,
      pay: (to, amount, memo) => deps.pay(to, amount, memo),
      findSent: (memo) => deps.findSent(memo),
      keep: (result) => details.put("result", result),
      network: `hedera:${net.network}`,
      usdc: cfg.USDC_TOKEN_ID,
      allowLocal: cfg.DIRECT_HIRE_LOCAL,
    }),
  pay: (to, amount, memo) =>
    transferUsdc(client, { tokenId: cfg.USDC_TOKEN_ID, from: me, to, amount, memo }),
  findSent: (memo) => findTransactionByMemo(net, me.accountId, memo),
  now: () => Date.now(),
};

const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`);

const agent = new Wagewright(
  {
    me: me.accountId,
    auctioneer: c.ESCROW_ID,
    hires,
    directHires: () =>
      directHires(registry, { ours, covered, outsideParent, allowLocal: cfg.DIRECT_HIRE_LOCAL }),
    ours,
    reserveMicros: toMicros(cfg.AGENT_RESERVE_USDC),
    log,
  },
  deps,
  state,
);

const econ = await agent.economics();
console.log(`Wagewright on ${net.network}: ${hashscan.account(net, me.accountId)}`);
console.log(
  `  balance ${econ.balance} USDC${cfg.AGENT_BALANCE_OVERRIDE ? " (override)" : ""}, ` +
    `reserve ${cfg.AGENT_RESERVE_USDC}, mode ${econ.mode}, margin ${econ.margin}%`,
);
for (const [kind, h] of hires) console.log(`  ${kind}: ${h.role} ${h.agent}, fee ${h.fee} USDC`);
// Listings arrive over the next few seconds; the agent picks them up on its next tick.
const stopRegistry = cfg.REGISTRY_TOPIC_ID
  ? subscribe(net, cfg.REGISTRY_TOPIC_ID, 0, (e) => void registry.push(e), {
      intervalMs: 5000,
      onError: (err) => console.log(`mirror (registry): ${String(err)}`),
    })
  : () => {};
setTimeout(() => {
  const direct = directHires(registry, {
    ours,
    covered,
    outsideParent,
    allowLocal: cfg.DIRECT_HIRE_LOCAL,
  });
  for (const [kind, h] of direct)
    console.log(`  ${kind}: hires ${h.ens} at ${h.endpoint}, ${h.fee} USDC (listed, no bidding)`);
}, 8000);
console.log(`  specialists at ${specialists} (start them with pnpm specialists)\n`);
agent.start();

// Direct sales: the same checks over x402, paid up front, no auction.
const sales = createSales({
  network: net.network,
  payTo: me.accountId,
  usdc: cfg.USDC_TOKEN_ID,
  facilitator: new HTTPFacilitatorClient({ url: facilitatorUrl(cfg) }),
  offers: offersFrom(hires),
  run: async ({ checkId, kind, details: body, price }) => {
    const detailsHash = details.put("task", body);
    const { mode } = await agent.economics();
    const maxTokens = MODE_RULES[mode].maxTokens || 400;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const solved = await callSpecialists<{ resultHash: string }>("solve", {
        taskId: checkId,
        kind,
        budget: price,
        detailsHash,
        maxTokens,
        attempt,
      });
      const { report, problems } = review(kind, solved.resultHash);
      if (report && problems.length === 0) return { resultHash: solved.resultHash, report };
      log(`sale ${checkId}: the result failed its checks: ${problems.join("; ")}`);
    }
    throw new Error("the result failed its checks twice");
  },
  onSold: async (sold) => {
    const line = await bookSale(sold, {
      me: me.accountId,
      hires,
      ours,
      pay: deps.pay,
      findSent: deps.findSent,
      postBooks: deps.postBooks,
    });
    log(line);
  },
});
sales.listen(cfg.AGENT_SALES_PORT, () => {
  console.log(`Selling checks over x402 at ${salesUrl(cfg)}/v1/checks`);
});

// Gas: when HBAR runs low, buy more with USDC on SaucerSwap, so the agent pays its own fees.
const gas = new GasKeeper(
  {
    minHbar: cfg.AGENT_MIN_HBAR,
    swapUsdc: cfg.AGENT_GAS_SWAP_USDC,
    reserveMicros: toMicros(cfg.AGENT_RESERVE_USDC),
  },
  {
    hbarTinybars: async () => BigInt((await getAccountBalance(net, me.accountId)).hbarTinybars),
    usdcMicros: () => tokenBalanceMicros(net, me.accountId, cfg.USDC_TOKEN_ID),
    quote: (usdcIn) => quoteUsdcForHbar(net, usdcIn),
    swap: async (usdcIn, minTinybars) =>
      swapUsdcForHbar(client, net, me, await quoteUsdcForHbar(net, usdcIn), minTinybars),
    postBooks: deps.postBooks,
    now: () => Date.now(),
    log,
  },
);
void gas.check();
const gasTimer = setInterval(() => void gas.check(), 10 * 60_000);

const stop = () => {
  clearInterval(gasTimer);
  stopRegistry();
  agent.stop();
  bidder.close();
  client.close();
  details.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
