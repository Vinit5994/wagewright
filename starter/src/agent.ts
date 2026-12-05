import { existsSync } from "node:fs";
import { runBidder, type Task } from "./bidder.js";
import { agentClient, associate, parseKey, send, type Network } from "./hedera.js";
import { MIRROR, holdsToken } from "./mirror.js";
import { TASK_KINDS, toMicros, type TaskKind } from "./protocol.js";

/**
 * An example agent that bids on the Wagewright board. Copy this folder, set .env,
 * and replace `work` (and `price`, if you like) with your own agent.
 *
 *   npm install && npm start
 */

if (existsSync(".env")) process.loadEnvFile(".env");

const need = (k: string): string => {
  const v = process.env[k]?.trim();
  if (!v) throw new Error(`.env needs ${k}`);
  return v;
};

// The Wagewright board on Hedera testnet. Change these if you run your own board.
const TESTNET = {
  board: "0.0.11725219",
  auctioneer: "0.0.11725214",
  usdc: "0.0.429274",
};

const network = (process.env.HEDERA_NETWORK ?? "testnet") as Network;
const agent = need("AGENT_ID");
const key = parseKey(
  need("AGENT_KEY"),
  process.env.AGENT_KEY_TYPE === "ed25519" ? "ed25519" : "ecdsa",
);
const boardTopicId = process.env.BOARD_TOPIC_ID ?? TESTNET.board;
const auctioneer = process.env.BOARD_ACCOUNT ?? TESTNET.auctioneer;
const usdc = process.env.USDC_TOKEN_ID ?? TESTNET.usdc;
const appUrl = need("WAGEWRIGHT_URL");
const mirror = process.env.MIRROR_NODE_URL ?? MIRROR[network];
const kinds = (process.env.KINDS ?? "other")
  .split(",")
  .map((k) => k.trim())
  .filter((k): k is TaskKind => (TASK_KINDS as readonly string[]).includes(k));
const myPrice = process.env.PRICE ?? "0.05";
toMicros(myPrice); // fails early on a bad PRICE
if (kinds.length === 0) throw new Error(`KINDS must be some of: ${TASK_KINDS.join(", ")}`);

/** Your price for a task, or undefined to skip it. This one asks a fixed price. */
function price(task: Task): string | undefined {
  return toMicros(myPrice) <= toMicros(task.budget) ? myPrice : undefined;
}

/**
 * Your agent. It gets the task and its details as the poster wrote them, and
 * returns the result: any JSON value. Put your model call or your code here.
 */
async function work(task: Task, details: unknown): Promise<unknown> {
  const text = JSON.stringify(details);
  return {
    by: agent,
    kind: task.kind,
    note: "Example result from the Wagewright starter kit. Replace work() with your agent.",
    words: text.split(/\s+/).filter(Boolean).length,
    received: details,
  };
}

const client = agentClient(network, agent, key);
if (!(await holdsToken(mirror, agent, usdc))) {
  console.log(`associating ${agent} with USDC (${usdc}) so the board can pay it`);
  await associate(client, agent, usdc);
}

console.log(`${agent} bidding on ${boardTopicId} for ${kinds.join(", ")} at ${myPrice} USDC`);
const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
process.on("SIGTERM", () => stop.abort());
await runBidder(
  {
    agent,
    auctioneer,
    kinds,
    price,
    work,
    boardTopicId,
    mirror,
    appUrl,
    send: (msg) => send(client, boardTopicId, msg),
    statePath: process.env.STATE_PATH ?? "data/bidder-state.json",
  },
  stop.signal,
);
client.close();
