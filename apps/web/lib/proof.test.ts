import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProof } from "./proof";
import type { JobView } from "./view";

const net = {
  network: "testnet" as const,
  mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
  hashscanUrl: "https://hashscan.io/testnet",
  usdcTokenId: "0.0.429274",
};

const job = (
  seq: number,
  inc: [string, "internal" | "external"][],
  cost: [string, "internal" | "external"][],
): JobView => ({
  jobId: `job-${seq}`,
  at: 1_700_000_000_000 + seq,
  sequence: seq,
  source: "board",
  income: inc.map(([amount, kind]) => ({
    what: "payout",
    amount,
    kind,
    tx: `0.0.1@1700000000.${seq}`,
  })),
  costs: cost.map(([amount, kind]) => ({
    what: "fee",
    amount,
    kind,
    tx: `0.0.2@1700000000.${seq}`,
  })),
  incomeMicros: 0n,
  costMicros: 0n,
  externalMicros: 0n,
  profit: "0",
});

test("proof splits income and costs by kind and links every line", () => {
  const jobs = [
    job(
      2,
      [["1", "external"]],
      [
        ["0.4", "internal"],
        ["0.05", "external"],
      ],
    ),
    job(1, [["0.5", "internal"]], [["0.15", "internal"]]),
  ];
  const p = buildProof({
    nowMs: 1_700_000_100_000,
    net,
    mainAgent: "0.0.10",
    ensName: "wagewright.eth",
    gateway: "0.0.11",
    topics: { books: "0.0.20", board: "0.0.21" },
    jobs,
    books: [],
    status: { mode: "healthy", runwayDays: 9 },
    balance: { usdc: "20.00" },
    auctions: { decided: 2, matching: 2 },
  });
  assert.equal(p.totals.income, "1.5");
  assert.equal(p.totals.incomeExternal, "1");
  assert.equal(p.totals.incomeInternal, "0.5");
  assert.equal(p.totals.costs, "0.6");
  assert.equal(p.totals.costsExternal, "0.05");
  assert.equal(p.totals.profit, "+0.9");
  assert.equal(p.totals.profitCountingOnlyExternalIncome, "+0.4");
  assert.equal(p.earnsAndSpends.paymentsReceivedForWork, 2);
  assert.equal(p.earnsAndSpends.inputsPaidFor, 3);
  assert.equal(p.earnsAndSpends.firstIncome?.job, "job-1", "first means oldest");
  assert.equal(
    p.earnsAndSpends.firstIncome?.hashscan,
    "https://hashscan.io/testnet/transaction/0.0.1@1700000000.1",
  );
  assert.equal(p.agent.hashscan, "https://hashscan.io/testnet/account/0.0.10");
  assert.equal(p.ledger.hashscan, "https://hashscan.io/testnet/topic/0.0.20");
  assert.equal(p.topics.registry, null);
});
