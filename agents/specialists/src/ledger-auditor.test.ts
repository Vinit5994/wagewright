import assert from "node:assert/strict";
import { test } from "node:test";
import { auditTarget, ledgerAuditor } from "./ledger-auditor.js";
import { fakeTools } from "./testing.js";

const ACC = "0.0.11725204";
const USDC = "0.0.429274";
const since = 1_800_000_000 - 7 * 86_400;
const task = (details: unknown) => ({
  taskId: "a1",
  kind: "ledger-audit" as const,
  budget: "1",
  details,
  maxTokens: 1500,
});

const usdcTx = (id: string, from: string, to: string, micros: number, result = "SUCCESS") => ({
  transaction_id: id,
  name: "CRYPTOTRANSFER",
  result,
  consensus_timestamp: "1799999000.000000000",
  token_transfers: [
    { token_id: USDC, account: from, amount: -micros },
    { token_id: USDC, account: to, amount: micros },
  ],
});

test("an agent that earns more than it spends and books on a topic passes", async () => {
  const tools = fakeTools({
    mirror: {
      [`/api/v1/accounts/${ACC}?transactions=false`]: {
        account: ACC,
        balance: { tokens: [{ token_id: USDC, balance: 20_047_376 }] },
      },
      [`/api/v1/transactions?account.id=${ACC}&timestamp=gte:${since}&limit=100&order=desc`]: {
        transactions: [
          usdcTx("p1", "0.0.900", ACC, 198_996),
          usdcTx("f1", ACC, "0.0.211", 150_000),
          usdcTx("bad", "0.0.900", ACC, 5_000_000, "INSUFFICIENT_PAYER_BALANCE"),
          {
            transaction_id: "m1",
            name: "CONSENSUSSUBMITMESSAGE",
            result: "SUCCESS",
            consensus_timestamp: "1799999100.0",
          },
        ],
        links: { next: null },
      },
    },
  });
  const report = await ledgerAuditor.solve(task({ account: ACC }), tools);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(report.verdict, "pass");
  assert.match(byId.profitable!.detail, /in 0.198996, out 0.15, net 0.048996/);
  assert.match(byId.earns!.detail, /from 1 accounts/);
  assert.deepEqual(ledgerAuditor.checklist(report), []);
});

test("a missing account fails without reading transactions", async () => {
  const tools = fakeTools({});
  const report = await ledgerAuditor.solve(task({ account: "0.0.1" }), tools);
  assert.equal(report.checks.find((c) => c.id === "exists")!.status, "not-met");
  assert.equal(report.verdict, "fail");
});

test("only a Hedera account id is a target", () => {
  assert.equal(typeof auditTarget({ account: "0.0.5" }), "object");
  assert.equal(typeof auditTarget({ account: "0.0.5/../../x" }), "string");
  assert.equal((auditTarget({ account: "0.0.5", days: 99 }) as { days: number }).days, 7);
});
