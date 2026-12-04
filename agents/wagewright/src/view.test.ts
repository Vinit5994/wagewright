import assert from "node:assert/strict";
import { test } from "node:test";
import { consensusNs, sealBid, type BoardEntry, type TopicMessage } from "@wagewright/core";
import { auctionResults, bookedTasks, jobOf, lastStatus, spendsOf } from "./view.js";

const T0 = 1_800_000_000;
const ME = "0.0.204";
const OTHER = "0.0.301";
const POSTER = "0.0.100";
const BOARD = "0.0.900";
const tx = (n: number) => `0.0.1@1800000000.00000000${n}`;
const at = (s: number) => consensusNs(`${T0 + s}.0`);

function topic() {
  const entries: BoardEntry[] = [];
  const add = (s: number, payer: string, message: TopicMessage) =>
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${T0 + s}.000000000`,
      payer,
      message,
    });
  const post = (taskId = "t1", kind: "readme-review" | "ledger-audit" = "readme-review") =>
    add(0, POSTER, {
      v: 1,
      type: "task.posted",
      taskId,
      kind,
      budget: "1",
      deadline: new Date((T0 + 3600) * 1000).toISOString(),
      poster: POSTER,
      detailsHash: "c".repeat(64),
      escrowTx: tx(1),
    });
  const bid = (agent: string, price: string, n: number, taskId = "t1") => {
    const salt = String(n).repeat(64);
    add(3 + n, agent, {
      v: 1,
      type: "bid.sealed",
      taskId,
      agent,
      commitment: sealBid({ taskId, agent, price, salt }),
    });
    return () => add(32 + n, agent, { v: 1, type: "bid.revealed", taskId, agent, price, salt });
  };
  return { entries, add, post, bid };
}

const opts = (s: number, booked: string[] = []) => ({
  me: ME,
  auctioneer: BOARD,
  kinds: ["readme-review"] as const,
  nowNs: at(s),
  booked: new Set(booked),
});

test("a job moves from bidding through delivery to collection and booking", () => {
  const t = topic();
  t.post();
  assert.equal(jobOf(t.entries, "t1", opts(5))?.phase, "can-bid");
  const revealMe = t.bid(ME, "0.3", 1);
  const revealOther = t.bid(OTHER, "0.5", 2);
  assert.equal(jobOf(t.entries, "t1", opts(10))?.phase, "sealed");
  assert.equal(jobOf(t.entries, "t1", opts(33))?.phase, "reveal-due");
  revealMe();
  revealOther();
  assert.equal(jobOf(t.entries, "t1", opts(36))?.phase, "revealed");
  assert.equal(jobOf(t.entries, "t1", opts(60))?.phase, "revealed"); // decided, award not posted
  t.add(50, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: ME, price: "0.3" });
  const work = jobOf(t.entries, "t1", opts(60));
  assert.equal(work?.phase, "work-due");
  assert.equal(work?.price, "0.3");
  t.add(70, ME, {
    v: 1,
    type: "result.submitted",
    taskId: "t1",
    agent: ME,
    resultHash: "d".repeat(64),
  });
  assert.equal(jobOf(t.entries, "t1", opts(80))?.phase, "delivered");
  t.add(90, BOARD, {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: ME,
    amount: "0.27",
    payoutTx: tx(2),
  });
  const collect = jobOf(t.entries, "t1", opts(100));
  assert.equal(collect?.phase, "collect-due");
  assert.equal(collect?.payout?.amount, "0.27");
  assert.equal(jobOf(t.entries, "t1", opts(100, ["t1"]))?.phase, "booked");
});

test("other people's jobs, kinds it can't do and missed deadlines are none", () => {
  const t = topic();
  t.post("t1");
  t.post("t2", "ledger-audit");
  t.bid(OTHER, "0.5", 1)();
  t.add(50, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: OTHER, price: "0.5" });
  assert.equal(jobOf(t.entries, "t1", opts(60))?.phase, "none");
  assert.equal(jobOf(t.entries, "t2", opts(5))?.phase, "none");

  const u = topic();
  u.post();
  u.bid(ME, "0.3", 1)();
  u.add(50, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: ME, price: "0.3" });
  assert.equal(jobOf(u.entries, "t1", opts(3601))?.phase, "none");
});

test("auction history counts only auctions the agent revealed in", () => {
  const t = topic();
  t.post("a");
  t.bid(ME, "0.3", 1, "a")();
  t.bid(OTHER, "0.2", 2, "a")();
  t.post("b");
  t.bid(ME, "0.3", 3, "b")();
  t.post("c");
  t.bid(OTHER, "0.2", 4, "c")();
  assert.deepEqual(auctionResults(t.entries, ME, at(100)), ["loss", "win"]);
});

test("spending comes from booked costs and model calls outside jobs, once each", () => {
  const books: BoardEntry[] = [];
  const add = (s: number, payer: string, message: TopicMessage) =>
    books.push({ sequence: books.length + 1, consensusAt: `${T0 + s}.000000000`, payer, message });
  add(10, "0.0.206", {
    v: 1,
    type: "inference.paid",
    caller: ME,
    model: "m",
    tokensIn: 10,
    tokensOut: 10,
    cost: "0.002",
    tx: tx(5),
    kind: "internal",
  });
  add(20, ME, {
    v: 1,
    type: "job.booked",
    jobId: "t1",
    taskId: "t1",
    income: [{ what: "payout", amount: "0.27", tx: tx(2), kind: "external" }],
    costs: [
      { what: "inference", amount: "0.002", tx: tx(5), kind: "internal" },
      { what: "specialist", amount: "0.15", tx: tx(6), kind: "internal" },
    ],
    profit: "0.118",
  });
  add(30, ME, { v: 1, type: "status", agent: ME, balance: "5", runwayDays: 9, mode: "healthy" });
  const spends = spendsOf(books, ME);
  assert.deepEqual(
    spends.map((s) => s.micros),
    [2000n, 150000n],
  );
  assert.deepEqual([...bookedTasks(books, ME)], ["t1"]);
  assert.equal(lastStatus(books, ME)?.mode, "healthy");
});
