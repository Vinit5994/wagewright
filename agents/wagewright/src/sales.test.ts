import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { FacilitatorClient } from "@x402/core/server";
import { PrivateKey } from "@x402/hedera";
import { payingFetch } from "@wagewright/gateway/client";
import type { TopicMessage } from "@wagewright/core";
import { hiresByKind } from "./agent.js";
import { bookSale, offersFrom } from "./checks.js";
import { checkPrice, createSales, type SaleRun, type Sold } from "./sales.js";

const BUYER = "0.0.7001";
const ME = "0.0.11725204";
const SETTLE_TX = "0.0.9185802@1764800000.123456789";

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
      return { isValid: true, payer: BUYER };
    },
    async settle() {
      this.settled += 1;
      return { success: true, transaction: SETTLE_TX, network: "hedera:testnet", payer: BUYER };
    },
  };
}

const hires = hiresByKind({
  LEDGER_AUDITOR_ID: "0.0.208",
  X402_TESTER_ID: "0.0.210",
  README_REVIEWER_ID: "0.0.211",
});

async function start(run: (s: SaleRun) => Promise<{ resultHash: string; report: unknown }>) {
  const facilitator = fakeFacilitator();
  const sold: Sold[] = [];
  const app = createSales({
    network: "testnet",
    payTo: ME,
    usdc: "0.0.429274",
    facilitator,
    offers: offersFrom(hires),
    run,
    onSold: async (s) => void sold.push(s),
    newId: () => "check-1",
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, facilitator, sold, close: () => server.close() };
}

const pay = () =>
  payingFetch({
    network: "testnet",
    accountId: BUYER,
    key: `0x${PrivateKey.generateECDSA().toStringRaw()}`,
  });
const post = (b: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(b),
});
const settle = () => new Promise((r) => setTimeout(r, 50));

test("prices are cost plus 30%, rounded up to 0.0001", () => {
  assert.equal(checkPrice("0.15"), "0.1976");
  assert.equal(checkPrice("0.4"), "0.5226");
  assert.equal(checkPrice("0.25", "0.01"), "0.3406");
});

test("the list and quotes are free, and bad details are turned away before payment", async () => {
  const s = await start(async () => ({ resultHash: "h", report: {} }));
  try {
    const list = (await (await fetch(`${s.url}/v1/checks`)).json()) as {
      checks: { kind: string; from: string }[];
    };
    assert.deepEqual(list.checks.map((c) => `${c.kind} ${c.from}`).sort(), [
      "ledger-audit 0.5226",
      "readme-review 0.1976",
      "x402-test 0.3276",
    ]);
    const q = await fetch(
      `${s.url}/v1/checks/quote`,
      post({ kind: "x402-test", details: { url: "https://a.example/x", maxPrice: "0.01" } }),
    );
    assert.equal(((await q.json()) as { price: string }).price, "0.3406");
    const bad = await fetch(`${s.url}/v1/checks/readme-review`, post({ nope: 1 }));
    assert.equal(bad.status, 400);
    assert.equal(s.facilitator.settled, 0);
  } finally {
    s.close();
  }
});

test("a paid check returns the report and settles once", async () => {
  const runs: SaleRun[] = [];
  const s = await start(async (r) => {
    runs.push(r);
    return { resultHash: "a".repeat(64), report: { verdict: "pass" } };
  });
  try {
    const unpaid = await fetch(`${s.url}/v1/checks/readme-review`, post({ repo: "o/r" }));
    assert.equal(unpaid.status, 402);
    const res = await pay()(`${s.url}/v1/checks/readme-review`, post({ repo: "o/r" }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { checkId: string; price: string; report: unknown };
    assert.equal(body.checkId, "check-1");
    assert.equal(body.price, "0.1976");
    assert.deepEqual(body.report, { verdict: "pass" });
    await settle();
    assert.equal(s.facilitator.settled, 1);
    assert.equal(runs.length, 1);
    assert.deepEqual(s.sold, [
      { checkId: "check-1", kind: "readme-review", price: "0.1976", payer: BUYER, tx: SETTLE_TX },
    ]);
  } finally {
    s.close();
  }
});

test("a check that fails is not charged", async () => {
  const s = await start(async () => {
    throw new Error("specialist down");
  });
  try {
    const res = await pay()(`${s.url}/v1/checks/ledger-audit`, post({ account: "0.0.5" }));
    assert.equal(res.status, 502);
    await settle();
    assert.equal(s.facilitator.settled, 0);
    assert.equal(s.sold.length, 0);
  } finally {
    s.close();
  }
});

test("a sale pays the specialist once and books an outside buyer as external income", async () => {
  const posted: TopicMessage[] = [];
  const paid: string[] = [];
  const b = {
    me: ME,
    hires,
    ours: new Set([ME]),
    pay: async (to: string, amount: string, memo: string) => {
      paid.push(`${to} ${amount} ${memo}`);
      return `${ME}@1764800001.000000001`;
    },
    findSent: async (memo: string) =>
      paid.some((p) => p.endsWith(memo)) ? `${ME}@1.1` : undefined,
    postBooks: async (m: TopicMessage) => (posted.push(m), { sequence: posted.length }),
  };
  const sold: Sold = {
    checkId: "check-1",
    kind: "readme-review",
    price: "0.1976",
    payer: BUYER,
    tx: SETTLE_TX,
  };
  await bookSale(sold, b);
  await bookSale(sold, b); // a repeat never pays twice
  assert.deepEqual(paid, ["0.0.211 0.15 Wagewright fee check-1"]);
  const job = posted[0];
  assert.equal(job?.type, "job.booked");
  if (job?.type !== "job.booked") return;
  assert.equal(job.income[0]?.kind, "external");
  assert.equal(job.profit, "0.0476");
});
