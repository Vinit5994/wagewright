import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { FacilitatorClient } from "@x402/core/server";
import { PrivateKey } from "@x402/hedera";
import { createGateway, type PaidCall } from "./app.js";
import { ask, payingFetch as agentFetch } from "./client.js";
import { ModelRefused, type CallModel } from "./model.js";

const PAYER = "0.0.11725204";
const SETTLE_TX = "0.0.9185802@1764800000.123456789";

/** Stands in for the x402 facilitator, so the test needs no network. */
function fakeFacilitator(): FacilitatorClient & { settled: number } {
  return {
    settled: 0,
    async getSupported() {
      return {
        kinds: [
          {
            x402Version: 2,
            scheme: "exact",
            network: "hedera:testnet",
            extra: { feePayer: "0.0.9185802" },
          },
        ],
        extensions: [],
        signers: {},
      };
    },
    async verify() {
      return { isValid: true, payer: PAYER };
    },
    async settle() {
      this.settled += 1;
      return { success: true, transaction: SETTLE_TX, network: "hedera:testnet", payer: PAYER };
    },
  };
}

const echoModel: CallModel = async (body) => ({
  model: "test-model",
  text: `echo: ${body.messages.at(-1)?.content}`,
  stopReason: "end_turn",
  inputTokens: 12,
  outputTokens: 5,
});

async function start(callModel: CallModel) {
  const facilitator = fakeFacilitator();
  const paid: PaidCall[] = [];
  const app = createGateway({
    network: "testnet",
    payTo: "0.0.11725206",
    usdc: "0.0.429274",
    model: "test-model",
    prices: { inPerMTok: 3, outPerMTok: 15 },
    margin: 0.2,
    maxTokens: 1000,
    facilitator,
    callModel,
    onPaid: async (p) => void paid.push(p),
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, facilitator, paid, close: () => server.close() };
}

function payingFetch() {
  const key = `0x${PrivateKey.generateECDSA().toStringRaw()}`;
  return agentFetch({ network: "testnet", accountId: PAYER, key });
}

const body = { messages: [{ role: "user", content: "hello" }], max_tokens: 100 };
const post = (b: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(b),
});

test("an unpaid call gets a 402 with the quoted USDC price", async () => {
  const gw = await start(echoModel);
  try {
    const res = await fetch(`${gw.url}/v1/messages`, post(body));
    assert.equal(res.status, 402);
    const required = JSON.parse(atob(res.headers.get("payment-required") ?? ""));
    const accept = required.accepts[0];
    assert.equal(accept.network, "hedera:testnet");
    assert.equal(accept.asset, "0.0.429274");
    assert.equal(accept.payTo, "0.0.11725206");
    // 3 input tokens * 3 + 100 output tokens * 15 = 1509 micro-USD, plus 20%, rounded up
    assert.equal(accept.amount, "1811");
    const quote = (await (await fetch(`${gw.url}/v1/quote`, post(body))).json()) as {
      price: string;
    };
    assert.equal(quote.price, "0.001811");
  } finally {
    gw.close();
  }
});

test("a paid call returns the answer and books the payment", async () => {
  const gw = await start(echoModel);
  try {
    const res = await payingFetch()(`${gw.url}/v1/messages`, post(body));
    assert.equal(res.status, 200);
    const out = (await res.json()) as { text: string; price: string };
    assert.equal(out.text, "echo: hello");
    assert.equal(out.price, "0.001811");
    assert.equal(gw.facilitator.settled, 1);
    assert.equal(gw.paid.length, 1);
    assert.equal(gw.paid[0]?.payer, PAYER);
    assert.equal(gw.paid[0]?.tx, SETTLE_TX);
    assert.equal(gw.paid[0]?.amount, "1811");
    assert.equal(gw.paid[0]?.result.usage.output_tokens, 5);
    const again = await ask(gw.url, payingFetch(), {
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 10,
    });
    assert.equal(again.result.text, "echo: hi");
    assert.equal(again.tx, SETTLE_TX);
    assert.equal(again.payer, PAYER);
  } finally {
    gw.close();
  }
});

test("a refused or failed model call is not charged", async () => {
  const gw = await start(async () => {
    throw new ModelRefused("no");
  });
  try {
    const res = await payingFetch()(`${gw.url}/v1/messages`, post(body));
    assert.equal(res.status, 422);
    assert.equal(gw.facilitator.settled, 0);
    assert.equal(gw.paid.length, 0);
  } finally {
    gw.close();
  }
});

test("a bad body is turned away before any payment", async () => {
  const gw = await start(echoModel);
  try {
    const res = await fetch(`${gw.url}/v1/messages`, post({ messages: [] }));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("payment-required"), null);
  } finally {
    gw.close();
  }
});
