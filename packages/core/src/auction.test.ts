import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BID_WINDOW_MS,
  REVEAL_WINDOW_MS,
  consensusNs,
  decideAuction,
  postedTaskIds,
  replayTask,
  type BoardEntry,
} from "./auction.js";
import { sealBid } from "./hash.js";
import type { TopicMessage } from "./messages.js";

const T0 = 1_800_000_000; // task posted at this second
const POSTER = "0.0.100";
const BOARD = "0.0.900";
const A = "0.0.201";
const B = "0.0.202";
const C = "0.0.203";
const salt = (n: number) => n.toString(16).padStart(64, "0");
const h = "b".repeat(64);
const tx = "0.0.100@1800000000.000000001";

/** Builds a board topic one message at a time, `at` seconds after T0. */
function board() {
  const entries: BoardEntry[] = [];
  const add = (at: number, payer: string, message: TopicMessage) => {
    const sec = T0 + Math.floor(at);
    const nanos = Math.round((at - Math.floor(at)) * 1e9);
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${sec}.${String(nanos).padStart(9, "0")}`,
      payer,
      message,
    });
  };
  return {
    entries,
    post: (at = 0, taskId = "t1", budget = "1", hire?: string) =>
      add(at, POSTER, {
        v: 1,
        type: "task.posted",
        taskId,
        kind: "readme-review",
        budget,
        deadline: "2026-12-06T12:00:00.000Z",
        poster: POSTER,
        detailsHash: h,
        escrowTx: tx,
        ...(hire ? { for: hire } : {}),
      }),
    seal: (at: number, agent: string, price: string, n: number, payer = agent, taskId = "t1") =>
      add(at, payer, {
        v: 1,
        type: "bid.sealed",
        taskId,
        agent,
        commitment: sealBid({ taskId, agent, price, salt: salt(n) }),
      }),
    reveal: (at: number, agent: string, price: string, n: number, payer = agent, taskId = "t1") =>
      add(at, payer, { v: 1, type: "bid.revealed", taskId, agent, price, salt: salt(n) }),
    award: (at: number, winner: string, price: string, payer = BOARD) =>
      add(at, payer, { v: 1, type: "task.awarded", taskId: "t1", winner, price }),
  };
}

const at = (s: number) => consensusNs(`${T0 + s}.0`);
const AFTER = at(120);

test("windows are 30 s of bids then 10 s of reveals", () => {
  assert.equal(BID_WINDOW_MS, 30_000);
  assert.equal(REVEAL_WINDOW_MS, 20_000);
  const b = board();
  b.post();
  assert.equal(decideAuction(b.entries, "t1", at(29))?.status, "bidding");
  assert.equal(decideAuction(b.entries, "t1", at(35))?.status, "revealing");
});

test("lowest revealed price wins; the rest are ranked", () => {
  const b = board();
  b.post();
  b.seal(3, A, "0.4", 1);
  b.seal(4, B, "0.25", 2);
  b.seal(5, C, "0.3", 3);
  b.reveal(31, A, "0.4", 1);
  b.reveal(32, B, "0.25", 2);
  b.reveal(33, C, "0.3", 3);
  const out = decideAuction(b.entries, "t1", AFTER);
  assert.equal(out?.status, "awarded");
  assert.equal(out?.winner?.agent, B);
  assert.deepEqual(
    out?.ranking.map((r) => r.agent),
    [B, C, A],
  );
});

test("a tie goes to the earliest sealed bid", () => {
  const b = board();
  b.post();
  b.seal(2, B, "0.3", 2);
  b.seal(6, A, "0.3", 1);
  b.reveal(31, A, "0.3", 1);
  b.reveal(31.5, B, "0.3", 2);
  const out = decideAuction(b.entries, "t1", AFTER);
  assert.equal(out?.winner?.agent, B);
});

test("late, early, mismatched, over-budget and spoofed bids don't count", () => {
  const b = board();
  b.post(0, "t1", "0.5");
  b.seal(3, A, "0.1", 1);
  b.reveal(20, A, "0.1", 1); // reveal during the bid window
  b.seal(30.5, B, "0.05", 2); // sealed after the bid window
  b.reveal(35, B, "0.05", 2);
  b.seal(4, C, "0.2", 3);
  b.reveal(36, C, "0.21", 3); // doesn't match the commitment
  b.seal(5, "0.0.204", "0.9", 4);
  b.reveal(37, "0.0.204", "0.9", 4); // over budget
  b.seal(6, "0.0.205", "0.01", 5, A); // someone else paid for it
  b.seal(7, POSTER, "0.01", 6); // poster bidding on own task
  const out = decideAuction(b.entries, "t1", AFTER);
  assert.notEqual(out?.status, "awarded");
  assert.equal(out?.ranking.length, 0);
  const reasons = out?.ignored.map((i) => i.reason) ?? [];
  assert.ok(reasons.includes("reveal doesn't match sealed bid"));
  assert.ok(reasons.includes("price outside 0 to budget"));
  assert.ok(reasons.includes("sent by another account"));
  assert.ok(reasons.includes("poster bid on own task"));
});

test("a direct hire only counts the hired agent's bid", () => {
  const b = board();
  b.post(0, "t1", "1", B);
  b.seal(3, A, "0.1", 1);
  b.seal(4, B, "0.5", 2);
  b.reveal(31, A, "0.1", 1);
  b.reveal(32, B, "0.5", 2);
  const out = decideAuction(b.entries, "t1", AFTER);
  assert.equal(out?.status, "awarded");
  assert.equal(out?.winner?.agent, B);
  assert.ok(out?.ignored.some((i) => i.reason === "task is a direct hire of another agent"));
});

test("no bids reopens once, then the task is refunded", () => {
  const b = board();
  b.post();
  let out = decideAuction(b.entries, "t1", at(55));
  assert.equal(out?.round, 2);
  assert.equal(out?.status, "bidding");
  b.seal(60, A, "0.6", 1);
  b.reveal(85, A, "0.6", 1);
  out = decideAuction(b.entries, "t1", AFTER);
  assert.equal(out?.status, "awarded");
  assert.equal(out?.round, 2);
  assert.equal(out?.winner?.agent, A);

  const empty = board();
  empty.post();
  assert.equal(decideAuction(empty.entries, "t1", AFTER)?.status, "no-bids");
});

test("replay matches a correct award and catches a wrong one", () => {
  const b = board();
  b.post();
  b.seal(3, A, "0.4", 1);
  b.seal(4, B, "0.2", 2);
  b.reveal(31, A, "0.4", 1);
  b.reveal(32, B, "0.2", 2);
  b.award(45, B, "0.2");
  assert.equal(replayTask(b.entries, "t1", BOARD, AFTER).matches, true);

  const wrong = board();
  wrong.post();
  wrong.seal(3, A, "0.4", 1);
  wrong.seal(4, B, "0.2", 2);
  wrong.reveal(31, A, "0.4", 1);
  wrong.reveal(32, B, "0.2", 2);
  wrong.award(45, A, "0.4");
  wrong.award(46, B, "0.2", A); // an award from anyone but the board doesn't count
  assert.equal(replayTask(wrong.entries, "t1", BOARD, AFTER).matches, false);
});

test("random auctions always replay to the same winner as a direct pick", () => {
  for (let run = 0; run < 200; run++) {
    const b = board();
    b.post();
    const agents = [A, B, C];
    const prices = agents.map(() => (1 + Math.floor(Math.random() * 20)) / 20);
    agents.forEach((ag, i) => b.seal(1 + i + Math.random(), ag, String(prices[i]), i + 1));
    agents.forEach((ag, i) => b.reveal(31 + i, ag, String(prices[i]), i + 1));
    const best = Math.min(...prices);
    const expected = agents[prices.indexOf(best)];
    const out = decideAuction(b.entries, "t1", AFTER);
    assert.equal(out?.winner?.agent, expected);
    b.award(45, out!.winner!.agent, out!.winner!.price);
    assert.equal(replayTask(b.entries, "t1", BOARD, AFTER).matches, true);
  }
});

test("task ids come back in posting order", () => {
  const b = board();
  b.post(0, "x");
  b.post(1, "y");
  b.post(2, "x");
  assert.deepEqual(postedTaskIds(b.entries), ["x", "y"]);
});
