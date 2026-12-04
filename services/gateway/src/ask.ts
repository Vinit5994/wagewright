import { gatewayUrl, loadConfig, toMicros } from "@wagewright/core";
import { getAccountBalance, hashscan, networkInfo } from "@wagewright/hedera";
import { ask, payingFetch, quote } from "./client.js";

// One paid model call from one of our agents' own wallets:
//   pnpm ask "Your question"            pays from the main agent
//   pnpm ask --as x402_tester "..."     pays from another agent in .env

const args = process.argv.slice(2);
let who = "MAIN_AGENT";
const asAt = args.indexOf("--as");
if (asAt >= 0) {
  who = (args[asAt + 1] ?? "").toUpperCase();
  args.splice(asAt, 2);
}
const question = args.join(" ").trim() || "In one sentence: what is Hedera Consensus Service?";

const cfg = loadConfig();
const env = cfg as unknown as Record<string, string | undefined>;
const accountId = env[`${who}_ID`];
const key = env[`${who}_KEY`];
if (!accountId || !key) {
  console.error(`Missing in .env: ${who}_ID and ${who}_KEY`);
  process.exit(1);
}
const net = networkInfo(cfg);
const url = gatewayUrl(cfg);
const body = { messages: [{ role: "user" as const, content: question }], max_tokens: 1000 };

const q = await quote(url, body);
console.log(`Gateway: ${url}`);
console.log(`Payer:   ${who.toLowerCase()} ${accountId}`);
console.log(`Price:   ${q.price} USDC (quoted for ${q.tokensIn} in + ${q.tokensOut} out tokens)`);

const balance = await getAccountBalance(net, accountId);
const usdc = balance.tokens.find((t) => t.token_id === cfg.USDC_TOKEN_ID)?.balance ?? 0;
if (BigInt(usdc) < toMicros(q.price)) {
  console.error(
    `\n${accountId} has ${usdc / 1e6} USDC, not enough for this call.` +
      `\nGet test USDC at https://faucet.circle.com (pick Hedera Testnet) for ${accountId}, then run this again.`,
  );
  process.exit(1);
}

const started = Date.now();
const out = await ask(url, payingFetch({ network: cfg.HEDERA_NETWORK, accountId, key }), body);
console.log(`\nAnswer (${out.result.model}, ${((Date.now() - started) / 1000).toFixed(1)}s):`);
console.log(out.result.text);
console.log(
  `\nUsed ${out.result.usage.input_tokens} in + ${out.result.usage.output_tokens} out tokens, paid ${out.result.price} USDC`,
);
if (out.tx) console.log(`Payment: ${hashscan.transaction(net, out.tx)}`);
if (cfg.BOOKS_TOPIC_ID) console.log(`Books:   ${hashscan.topic(net, cfg.BOOKS_TOPIC_ID)}`);
