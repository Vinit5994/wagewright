import { fileURLToPath } from "node:url";
import { FLEET, loadConfig, requireConfig, specialistsUrl, toMicros } from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder } from "@wagewright/board/bidder";
import { SPECIALISTS, type Report } from "@wagewright/specialists";
import {
  findTransactionByMemo,
  hashscan,
  makeClient,
  networkInfo,
  publish,
  signer,
  subscribe,
  tokenBalanceMicros,
  transferUsdc,
} from "@wagewright/hedera";
import { Wagewright, hiresByKind, type AgentDeps } from "./agent.js";
import { AgentState } from "./state.js";
import type { Job } from "./view.js";

// Wagewright, the main agent:  pnpm agent
// Bids on board tasks its specialists can do, hires them for the work, checks it, delivers,
// pays them once the board pays it, and books each job's profit.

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
async function hire<T>(
  route: "estimate" | "solve",
  job: Job,
  maxTokens: number,
  attempt = 1,
): Promise<T> {
  const res = await fetch(`${specialists}/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      taskId: job.taskId,
      kind: job.task.kind,
      budget: job.task.budget,
      detailsHash: job.task.detailsHash,
      maxTokens,
      attempt,
    }),
    signal: AbortSignal.timeout(route === "solve" ? 180_000 : 15_000),
  });
  if (!res.ok)
    throw new Error(`specialists ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

const ids = cfg as unknown as Record<string, string | undefined>;
const hires = hiresByKind(ids);
const ours = new Set(
  [...FLEET.map((m) => ids[`${m.envPrefix}_ID`]), cfg.DEMO_POSTER_ID, cfg.ESCROW_ID].filter(
    (id): id is string => !!id,
  ),
);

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
    const stored = details.get(solved.resultHash);
    const checklist = SPECIALISTS[job.task.kind]?.checklist;
    if (!stored || !checklist)
      return { resultHash: solved.resultHash, problems: ["result not found"] };
    return {
      resultHash: solved.resultHash,
      problems: checklist(JSON.parse(stored.body) as Report),
    };
  },
  pay: (to, amount, memo) =>
    transferUsdc(client, { tokenId: cfg.USDC_TOKEN_ID, from: me, to, amount, memo }),
  findSent: (memo) => findTransactionByMemo(net, me.accountId, memo),
  now: () => Date.now(),
};

const agent = new Wagewright(
  {
    me: me.accountId,
    auctioneer: c.ESCROW_ID,
    hires,
    ours,
    reserveMicros: toMicros(cfg.AGENT_RESERVE_USDC),
    log: (line) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`),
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
console.log(`  specialists at ${specialists} (start them with pnpm specialists)\n`);
agent.start();

const stop = () => {
  agent.stop();
  bidder.close();
  client.close();
  details.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
