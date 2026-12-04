import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_X402_PRICE, x402Target, x402Tester } from "./x402-tester.js";
import { fakeTools } from "./testing.js";

const URL_ = "https://api.example.com/v1/data";
const task = (details: unknown) => ({
  taskId: "x1",
  kind: "x402-test" as const,
  budget: "1",
  details,
  maxTokens: 1500,
});
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

const terms = (amount: string) => ({
  x402Version: 2,
  resource: { url: URL_ },
  accepts: [
    {
      scheme: "exact",
      network: "hedera:testnet",
      asset: "0.0.429274",
      amount,
      payTo: "0.0.11725206",
      maxTimeoutSeconds: 60,
      extra: {},
    },
  ],
});

test("a working endpoint is paid once and passes every check", async () => {
  const tools = fakeTools({
    responses: {
      [`GET ${URL_}`]: () =>
        new Response("{}", { status: 402, headers: { "payment-required": b64(terms("1000")) } }),
      [`PAID ${URL_}`]: () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            "payment-response": b64({
              success: true,
              transaction: "0.0.11725210@1800000000.000000001",
              network: "hedera:testnet",
              payer: "0.0.11725210",
            }),
          },
        }),
    },
    mirror: {
      "/api/v1/transactions/0.0.11725210-1800000000-000000001": {
        transactions: [{ result: "SUCCESS" }],
      },
    },
  });
  const report = await x402Tester.solve(task({ url: URL_ }), tools);
  assert.deepEqual(
    report.checks.map((c) => c.status),
    ["met", "met", "met", "met", "met"],
  );
  assert.deepEqual(
    report.spend.map((s) => [s.what, s.amount]),
    [
      ["x402 payment", "0.001"],
      ["model call", "0.0011"],
    ],
  );
  assert.deepEqual(x402Tester.checklist(report), []);
});

test("an endpoint priced over the cap is not paid", async () => {
  const tools = fakeTools({
    responses: {
      [`GET ${URL_}`]: () =>
        new Response("{}", { status: 402, headers: { "payment-required": b64(terms("900000")) } }),
    },
  });
  const report = await x402Tester.solve(task({ url: URL_, maxPrice: "0.01" }), tools);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.price, "not-met");
  assert.equal(byId.delivers, "unknown");
  assert.equal(
    report.spend.some((s) => s.what === "x402 payment"),
    false,
  );
});

test("an endpoint that doesn't ask for payment fails the first check", async () => {
  const tools = fakeTools({
    responses: { [`GET ${URL_}`]: () => new Response("free", { status: 200 }) },
  });
  const report = await x402Tester.solve(task({ url: URL_ }), tools);
  assert.equal(report.checks[0]!.status, "not-met");
  assert.equal(report.verdict, "fail");
});

test("the task can lower the price cap but never raise it", () => {
  assert.equal(
    (x402Target({ url: URL_, maxPrice: "5" }) as { maxPrice: string }).maxPrice,
    MAX_X402_PRICE,
  );
  assert.equal(
    (x402Target({ url: URL_, maxPrice: "0.01" }) as { maxPrice: string }).maxPrice,
    "0.01",
  );
  assert.equal(typeof x402Target({ url: "ftp://x" }), "string");
});
