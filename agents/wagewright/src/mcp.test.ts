import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FacilitatorClient } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { createx402MCPClient } from "@x402/mcp";
import { hiresByKind } from "./agent.js";
import { offersFrom } from "./checks.js";
import { mcpPrices } from "./mcp.js";
import { createSales, type SaleRun, type Sold } from "./sales.js";

const BUYER = "0.0.7001";
const ME = "0.0.11725204";
const SETTLE_TX = "0.0.9185802@1764800000.123456789";
const NETWORK = "hedera:testnet" as Network;

function fakeFacilitator(): FacilitatorClient & { settled: number } {
  return {
    settled: 0,
    async getSupported() {
      return {
        kinds: [
          { x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: "0.0.9185802" } },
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
      return { success: true, transaction: SETTLE_TX, network: NETWORK, payer: BUYER };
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
  const runs: SaleRun[] = [];
  const app = createSales({
    network: "testnet",
    payTo: ME,
    usdc: "0.0.429274",
    facilitator,
    offers: offersFrom(hires),
    run: (s) => (runs.push(s), run(s)),
    onSold: async (s) => void sold.push(s),
    newId: () => "check-1",
    syncFacilitatorOnStart: false,
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  const key = PrivateKey.generateECDSA();
  const client = createx402MCPClient({
    name: "test-buyer",
    version: "1.0.0",
    schemes: [
      {
        network: NETWORK,
        client: new ExactHederaScheme(createClientHederaSigner(BUYER, key, { network: NETWORK })),
      },
    ],
    autoPayment: true,
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return {
    client,
    facilitator,
    sold,
    runs,
    close: async () => {
      await client.close();
      server.close();
    },
  };
}

const json = (r: { content: unknown }) =>
  JSON.parse((r.content as { text: string }[])[0]!.text) as Record<string, unknown>;
const settle = () => new Promise((r) => setTimeout(r, 50));

test("tool prices: the x402 test is priced for the most it may pay the endpoint", () => {
  assert.deepEqual(mcpPrices(offersFrom(hires)), {
    buy_readme_review: "0.1976",
    buy_ledger_audit: "0.5226",
    buy_x402_test: "0.3406",
  });
});

test("an MCP client lists the checks, gets a free quote, and is refused bad details unpaid", async () => {
  const s = await start(async () => ({ resultHash: "h", report: {} }));
  try {
    const { tools } = await s.client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "buy_ledger_audit",
      "buy_readme_review",
      "buy_x402_test",
      "list_checks",
      "quote_check",
    ]);
    const list = json(await s.client.callTool("list_checks", {}));
    assert.equal((list.tools as unknown[]).length, 3);
    const q = json(
      await s.client.callTool("quote_check", {
        tool: "buy_ledger_audit",
        args: { account: "0.0.5" },
      }),
    );
    assert.equal(q.price, "0.5226");
    const bad = await s.client.callTool("buy_ledger_audit", { account: "not-an-account" });
    assert.equal(bad.isError, true);
    assert.equal(s.facilitator.settled, 0);
    assert.equal(s.runs.length, 0);
  } finally {
    await s.close();
  }
});

test("a paid tool call returns the report, settles once and is booked", async () => {
  const s = await start(async () => ({ resultHash: "a".repeat(64), report: { verdict: "pass" } }));
  try {
    const res = await s.client.callTool("buy_readme_review", { repo: "o/r" });
    assert.notEqual(res.isError, true);
    assert.equal(res.paymentMade, true);
    const body = json(res);
    assert.equal(body.checkId, "check-1");
    assert.equal(body.price, "0.1976");
    assert.deepEqual(body.report, { verdict: "pass" });
    await settle();
    assert.equal(s.facilitator.settled, 1);
    assert.deepEqual(s.sold, [
      { checkId: "check-1", kind: "readme-review", price: "0.1976", payer: BUYER, tx: SETTLE_TX },
    ]);
  } finally {
    await s.close();
  }
});

test("the x402 test never pays the endpoint more than 0.01, and a failed check isn't charged", async () => {
  const s = await start(async () => {
    throw new Error("specialist down");
  });
  try {
    const res = await s.client.callTool("buy_x402_test", {
      url: "https://a.example/x",
      maxPrice: "0.05",
    });
    assert.equal(res.isError, true);
    assert.equal((s.runs[0]?.details as { maxPrice: string }).maxPrice, "0.01");
    await settle();
    assert.equal(s.facilitator.settled, 0);
    assert.equal(s.sold.length, 0);
  } finally {
    await s.close();
  }
});
