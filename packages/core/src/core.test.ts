import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentHash,
  decodeMessage,
  encodeMessage,
  fromMicros,
  newSalt,
  revealMatches,
  sealBid,
  toMicros,
  type TopicMessage,
} from "./index.js";

const tx = "0.0.1234@1764800000.123456789";
const h = "a".repeat(64);

test("money round-trips through micro-units", () => {
  assert.equal(toMicros("1.5"), 1_500_000n);
  assert.equal(toMicros("0.000001"), 1n);
  assert.equal(fromMicros(1_500_000n), "1.5");
  assert.equal(fromMicros(-710_000n), "-0.71");
  assert.throws(() => toMicros("1.1234567"));
});

test("content hash ignores key order", () => {
  assert.equal(
    contentHash({ a: 1, b: [2, { c: 3, d: 4 }] }),
    contentHash({ b: [2, { d: 4, c: 3 }], a: 1 }),
  );
});

test("sealed bids reveal only with the same price and salt", () => {
  const salt = newSalt();
  const bid = { taskId: "t1", agent: "0.0.5", price: "1.50", salt };
  const commitment = sealBid(bid);
  assert.ok(revealMatches(commitment, bid));
  assert.ok(!revealMatches(commitment, { ...bid, price: "1.40" }));
  assert.ok(!revealMatches(commitment, { ...bid, salt: newSalt() }));
});

test("one of each message encodes under 1 KB and decodes back", () => {
  const msgs: TopicMessage[] = [
    {
      v: 1,
      type: "task.posted",
      taskId: "t1",
      kind: "ledger-audit",
      budget: "2",
      deadline: "2026-12-05T10:00:00Z",
      poster: "0.0.10",
      detailsHash: h,
      escrowTx: tx,
    },
    { v: 1, type: "bid.sealed", taskId: "t1", agent: "0.0.11", commitment: h },
    { v: 1, type: "bid.revealed", taskId: "t1", agent: "0.0.11", price: "1.5", salt: h },
    { v: 1, type: "task.awarded", taskId: "t1", winner: "0.0.11", price: "1.5", refundTx: tx },
    { v: 1, type: "result.submitted", taskId: "t1", agent: "0.0.11", resultHash: h },
    { v: 1, type: "payout.sent", taskId: "t1", to: "0.0.11", amount: "1.5", payoutTx: tx },
    {
      v: 1,
      type: "job.booked",
      jobId: "j1",
      taskId: "t1",
      income: [{ what: "payout", amount: "1.5", tx, kind: "external" }],
      costs: [
        { what: "ledger-auditor", amount: "0.4", tx, kind: "internal" },
        { what: "model calls", amount: "0.1", tx, kind: "internal" },
        { what: "outside agent", amount: "0.2", tx, kind: "external" },
        { what: "hedera fees", amount: "0.01", tx, kind: "external" },
      ],
      profit: "0.79",
    },
    {
      v: 1,
      type: "inference.paid",
      caller: "0.0.11",
      model: "small-model",
      tokensIn: 1200,
      tokensOut: 300,
      cost: "0.004",
      tx,
      kind: "internal",
    },
    {
      v: 1,
      type: "agent.listed",
      agent: "0.0.20",
      name: "probe",
      kinds: ["x402-test"],
      lowestPrice: "0.6",
      endpoint: "https://example.com/solve",
      profileHash: h,
    },
    { v: 1, type: "status", agent: "0.0.11", balance: "12.5", runwayDays: 4.2, mode: "lean" },
  ];
  for (const m of msgs) {
    const text = encodeMessage(m);
    assert.ok(Buffer.byteLength(text) <= 1024, m.type);
    assert.deepEqual(decodeMessage(text), m);
  }
});

test("invalid messages are rejected", () => {
  assert.equal(decodeMessage("not json"), null);
  assert.equal(
    decodeMessage(
      JSON.stringify({ v: 1, type: "bid.sealed", taskId: "t1", agent: "bob", commitment: h }),
    ),
    null,
  );
  assert.equal(decodeMessage(JSON.stringify({ v: 2, type: "status" })), null);
});

test("details store returns the text behind a hash", async () => {
  const { DetailsStore } = await import("./store.js");
  const store = new DetailsStore(":memory:");
  const details = { title: "Audit 0.0.123", rules: ["earns", "spends"] };
  const hash = store.put("task", details);
  assert.equal(hash, contentHash(details));
  assert.equal(store.get(hash)?.body, JSON.stringify(details));
  assert.equal(store.get("0".repeat(64)), undefined);
  store.close();
});
