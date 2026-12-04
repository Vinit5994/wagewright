import { fileURLToPath } from "node:url";
import { FLEET, gatewayUrl, loadConfig, requireConfig, toMicros } from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { Bidder } from "@wagewright/board/bidder";
import { ask, payingFetch } from "@wagewright/gateway/client";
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
import { estimateCall, workRequest } from "./work.js";

// Wagewright, the main agent:  pnpm agent
// Bids on board tasks its specialists can do, hands them the work, delivers,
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
const url = gatewayUrl(cfg);
const pay = payingFetch({ network: net.network, accountId: me.accountId, key: c.MAIN_AGENT_KEY });

const ids = cfg as unknown as Record<string, string | undefined>;
const hires = hiresByKind(ids);
const ours = new Set(
  [...FLEET.map((m) => ids[`${m.envPrefix}_ID`]), cfg.DEMO_POSTER_ID, cfg.ESCROW_ID].filter(
    (id): id is string => !!id,
  ),
);
const prices = {
  inPerMTok: cfg.LLM_PRICE_IN_PER_MTOK ?? 0,
  outPerMTok: cfg.LLM_PRICE_OUT_PER_MTOK ?? 0,
};
const detailsOf = (hash: string) => details.get(hash)?.body;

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
  inferenceEstimate: (job, maxTokens) =>
    estimateCall(
      workRequest(job.task.kind, job.taskId, detailsOf(job.task.detailsHash), maxTokens),
      prices,
      cfg.GATEWAY_MARGIN,
    ),
  work: async (job, hire, maxTokens) => {
    const body = workRequest(job.task.kind, job.taskId, detailsOf(job.task.detailsHash), maxTokens);
    const answer = await ask(url, pay, body);
    const resultHash = details.put("result", {
      taskId: job.taskId,
      kind: job.task.kind,
      by: hire.role,
      text: answer.result.text,
    });
    return {
      resultHash,
      inference: answer.tx ? { amount: answer.result.price, tx: answer.tx } : undefined,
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
console.log(`  model calls through ${url}\n`);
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
