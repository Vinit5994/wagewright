import { fileURLToPath } from "node:url";
import {
  FLEET,
  gatewayUrl,
  loadConfig,
  quoteCall,
  specialistsUrl,
  type TaskKind,
} from "@wagewright/core";
import { DetailsStore } from "@wagewright/core/store";
import { ask, payingFetch } from "@wagewright/gateway/client";
import { hashscan, networkInfo } from "@wagewright/hedera";
import { SPECIALISTS } from "./lib.js";
import { safeFetch } from "./safe-fetch.js";
import { createService, type Hired } from "./service.js";
import type { ModelCall, Tools } from "./types.js";

// The specialists:  pnpm specialists
// Ledger Auditor, x402 Tester and README Reviewer, each with its own Hedera
// account paying for its own model calls. The main agent hires them on localhost.

const cfg = loadConfig();
const net = networkInfo(cfg);
const gateway = gatewayUrl(cfg);
const data = (file: string) => fileURLToPath(new URL(`../../../data/${file}`, import.meta.url));
const store = new DetailsStore(data("details.db"));
const prices = {
  inPerMTok: cfg.LLM_PRICE_IN_PER_MTOK ?? 0,
  outPerMTok: cfg.LLM_PRICE_OUT_PER_MTOK ?? 0,
};
const ids = cfg as unknown as Record<string, string | undefined>;

// Public https pages only, plus our own gateway so the x402 Tester can test it.
const allow = [new URL(gateway).origin];
const publicFetch = safeFetch();
const endpointFetch = safeFetch({ allow });

function toolsFor(accountId: string, key: string): Tools {
  const pay = payingFetch({ network: net.network, accountId, key });
  return {
    async fetchText(url) {
      const res = await publicFetch(url);
      return { status: res.status, text: await res.text() };
    },
    async mirror<T>(path: string) {
      if (!path.startsWith("/api/v1/")) throw new Error(`not a mirror node path: ${path}`);
      const res = await fetch(`${net.mirrorNodeUrl}${path}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`mirror ${res.status} for ${path}`);
      return (await res.json()) as T;
    },
    async ask(call: ModelCall) {
      const answer = await ask(gateway, pay, call);
      return {
        text: answer.result.text,
        price: answer.result.price,
        tx: answer.tx,
        cut: answer.result.stop_reason === "max_tokens",
      };
    },
    quote: (call) =>
      quoteCall(
        {
          inputChars: call.system.length + call.messages.reduce((n, m) => n + m.content.length, 0),
          maxTokens: call.max_tokens,
        },
        prices,
        cfg.GATEWAY_MARGIN,
      ).price,
    request: (url, init) => endpointFetch(url, init),
    paidRequest: (url, init, maxPrice) =>
      payingFetch(
        { network: net.network, accountId, key },
        { maxPerPayment: maxPrice, baseFetch: endpointFetch },
      )(url, init),
    network: net.network,
    usdcTokenId: cfg.USDC_TOKEN_ID,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

const hired = new Map<TaskKind, Hired>();
for (const m of FLEET) {
  const account = ids[`${m.envPrefix}_ID`];
  const key = ids[`${m.envPrefix}_KEY`];
  if (!m.fee || m.envPrefix === "MAIN_AGENT") continue;
  for (const kind of m.kinds) {
    const specialist = SPECIALISTS[kind];
    if (!specialist) continue;
    if (!account || !key) {
      console.log(`  ${m.role}: ${m.envPrefix}_ID and _KEY not set, skipped`);
      continue;
    }
    hired.set(kind, { specialist, tools: toolsFor(account, key), fee: m.fee, account });
  }
}

const url = new URL(specialistsUrl(cfg));
const server = createService({
  hired,
  details: (hash) => store.get(hash)?.body,
  store: (report) => store.put("result", report),
  log: (line) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`),
});
server.listen(Number(url.port || cfg.SPECIALISTS_PORT), cfg.SPECIALISTS_HOST, () => {
  console.log(
    `Specialists on ${net.network}, listening on ${url.origin}` +
      (cfg.SPECIALISTS_HOST === "127.0.0.1" ? " (localhost only)" : ` (${cfg.SPECIALISTS_HOST})`),
  );
  for (const [kind, h] of hired) {
    console.log(
      `  ${h.specialist.role.padEnd(16)} ${kind.padEnd(14)} fee ${h.fee} USDC  ${hashscan.account(net, h.account)}`,
    );
  }
  console.log(`  model calls through ${gateway}\n`);
});

const stop = () => {
  server.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
