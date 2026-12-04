import assert from "node:assert/strict";
import { test } from "node:test";
import { consensusNs, type BoardEntry } from "./auction.js";
import { sealBid } from "./hash.js";
import { decodeMessage, encodeMessage, type TopicMessage } from "./messages.js";
import {
  DISPUTE_WINDOW_MS,
  boardFee,
  checkEscrow,
  mirrorTxId,
  settleTask,
  type SettlementOptions,
} from "./settlement.js";

const T0 = 1_800_000_000;
const POSTER = "0.0.100";
const BOARD = "0.0.900";
const HOUSE = "0.0.201"; // one of ours
const OUT1 = "0.0.301"; // listed outside agents
const OUT2 = "0.0.302";
const h = "c".repeat(64);
const tx = "0.0.100@1800000000.000000001";
const salt = (n: number) => n.toString(16).padStart(64, "0");
const at = (s: number) => consensusNs(`${T0 + s}.0`);
// Deadline one hour after posting.
const DEADLINE = new Date((T0 + 3600) * 1000).toISOString();

function board() {
  const entries: BoardEntry[] = [];
  const add = (s: number, payer: string, message: TopicMessage) =>
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${T0 + s}.000000000`,
      payer,
      message,
    });
  const b = {
    entries,
    add,
    post: (budget = "1") =>
      add(0, POSTER, {
        v: 1,
        type: "task.posted",
        taskId: "t1",
        kind: "readme-review",
        budget,
        deadline: DEADLINE,
        poster: POSTER,
        detailsHash: h,
        escrowTx: tx,
      }),
    bid: (agent: string, price: string, n: number) => {
      add(5 + n, agent, {
        v: 1,
        type: "bid.sealed",
        taskId: "t1",
        agent,
        commitment: sealBid({ taskId: "t1", agent, price, salt: salt(n) }),
      });
    },
    reveal: (agent: string, price: string, n: number) =>
      add(31 + n, agent, { v: 1, type: "bid.revealed", taskId: "t1", agent, price, salt: salt(n) }),
    award: (s: number, winner: string, price: string, replaces?: string) =>
      add(s, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner, price, replaces }),
    result: (s: number, agent: string, payer = agent) =>
      add(s, payer, { v: 1, type: "result.submitted", taskId: "t1", agent, resultHash: h }),
    accept: (s: number, payer = POSTER) =>
      add(s, payer, { v: 1, type: "result.accepted", taskId: "t1", poster: POSTER }),
    dispute: (s: number) =>
      add(s, POSTER, {
        v: 1,
        type: "result.disputed",
        taskId: "t1",
        poster: POSTER,
        reason: "summary missed two checklist items",
      }),
  };
  return b;
}

/** Posted, with bids from an outside agent (0.4), ours (0.5) and another outside agent (0.6). */
function auctioned() {
  const b = board();
  b.post("1");
  b.bid(OUT1, "0.4", 1);
  b.bid(HOUSE, "0.5", 2);
  b.bid(OUT2, "0.6", 3);
  b.reveal(OUT1, "0.4", 1);
  b.reveal(HOUSE, "0.5", 2);
  b.reveal(OUT2, "0.6", 3);
  return b;
}

const opts = (nowS: number): SettlementOptions => ({
  auctioneer: BOARD,
  nowNs: at(nowS),
  houseAgents: new Set([HOUSE]),
});

test("new message types round-trip and stay under 1 KB", () => {
  const msgs: TopicMessage[] = [
    { v: 1, type: "result.accepted", taskId: "t1", poster: POSTER },
    { v: 1, type: "result.disputed", taskId: "t1", poster: POSTER, reason: "x".repeat(200) },
    {
      v: 1,
      type: "task.expired",
      taskId: "t1",
      reason: "missed-deadline",
      refund: "1",
      refundTo: POSTER,
      refundTx: tx,
    },
    {
      v: 1,
      type: "payout.sent",
      taskId: "t1",
      to: OUT1,
      amount: "0.36",
      payoutTx: tx,
      fee: "0.04",
      refund: "0.6",
      refundTo: POSTER,
    },
  ];
  for (const m of msgs) assert.deepEqual(decodeMessage(encodeMessage(m)), m);
});

test("during the auction there is nothing to settle", () => {
  const b = auctioned();
  assert.equal(settleTask(b.entries, "t1", opts(20))?.state, "auction");
});

test("after the reveal window the lowest bidder is due an award", () => {
  const s = settleTask(auctioned().entries, "t1", opts(60));
  assert.equal(s?.state, "award-due");
  assert.equal(s?.state === "award-due" && s.next.agent, OUT1);
});

test("no valid bids in either round: the whole budget is due back", () => {
  const b = board();
  b.post("1");
  const s = settleTask(b.entries, "t1", opts(200));
  assert.deepEqual(s, { state: "refund-due", reason: "no-bids", refund: "1", poster: POSTER });
});

test("an accepted result from an outside agent pays price minus 10%, change to the poster", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.result(600, OUT1);
  b.accept(700);
  const s = settleTask(b.entries, "t1", opts(800));
  assert.equal(s?.state, "payout-due");
  if (s?.state !== "payout-due") return;
  assert.deepEqual(s.payout, {
    winner: OUT1,
    price: "0.4",
    fee: "0.04",
    winnerGets: "0.36",
    refund: "0.6",
    poster: POSTER,
    because: "accepted",
  });
});

test("our own agents pay no board fee", () => {
  assert.equal(boardFee("0.5", HOUSE, new Set([HOUSE])), "0");
  assert.equal(boardFee("0.5", OUT1, new Set([HOUSE])), "0.05");
  assert.equal(boardFee("0.000009", OUT1, new Set()), "0"); // rounds down
});

test("a result waits for review, then pays out if the poster stays silent", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.result(600, OUT1);
  const window = DISPUTE_WINDOW_MS / 1000;
  assert.equal(settleTask(b.entries, "t1", opts(600 + window - 1))?.state, "in-review");
  const s = settleTask(b.entries, "t1", opts(600 + window + 1));
  assert.equal(s?.state, "payout-due");
  assert.equal(s?.state === "payout-due" && s.payout.because, "no-dispute");
});

test("a dispute inside the window holds the payout", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.result(600, OUT1);
  b.dispute(650);
  b.accept(660); // the first answer decides
  const s = settleTask(b.entries, "t1", opts(5000));
  assert.equal(s?.state, "disputed");
});

test("only the poster can accept, and only the assignee's own result counts", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.result(600, OUT1, OUT2); // sent by someone else
  assert.equal(settleTask(b.entries, "t1", opts(700))?.state, "working");
  b.result(610, OUT1);
  b.accept(620, OUT2); // not the poster
  assert.equal(settleTask(b.entries, "t1", opts(700))?.state, "in-review");
});

test("a missed deadline moves the task to the next bidder, who gets the same time", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  assert.equal(settleTask(b.entries, "t1", opts(3599))?.state, "working");
  const s = settleTask(b.entries, "t1", opts(3601));
  assert.equal(s?.state, "reassign-due");
  assert.equal(s?.state === "reassign-due" && s.next.agent, HOUSE);

  b.award(3610, HOUSE, "0.5", OUT1);
  const w = settleTask(b.entries, "t1", opts(3620));
  assert.equal(w?.state, "working");
  // 3600 s of work from the reassignment, not from posting.
  assert.equal(w?.state === "working" && w.assignee.deadlineNs, at(3610 + 3600));

  b.result(4000, OUT1); // the old assignee is too late to count
  assert.equal(settleTask(b.entries, "t1", opts(4100))?.state, "working");
  b.result(4200, HOUSE);
  b.accept(4300);
  const p = settleTask(b.entries, "t1", opts(4400));
  assert.equal(p?.state === "payout-due" && p.payout.fee, "0");
  assert.equal(p?.state === "payout-due" && p.payout.refund, "0.5");
});

test("when every bidder misses, the whole budget is due back", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.award(3610, HOUSE, "0.5", OUT1);
  b.award(7220, OUT2, "0.6", HOUSE);
  const s = settleTask(b.entries, "t1", opts(7220 + 3601));
  assert.deepEqual(s, {
    state: "refund-due",
    reason: "missed-deadline",
    refund: "1",
    poster: POSTER,
  });
});

test("once the board posts a payout or expiry the task is closed", () => {
  const b = auctioned();
  b.award(45, OUT1, "0.4");
  b.result(600, OUT1);
  b.accept(700);
  b.add(710, OUT2, {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: OUT2,
    amount: "1",
    payoutTx: tx,
  });
  assert.equal(settleTask(b.entries, "t1", opts(800))?.state, "payout-due"); // not the board
  b.add(720, BOARD, {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: OUT1,
    amount: "0.36",
    payoutTx: tx,
  });
  assert.deepEqual(settleTask(b.entries, "t1", opts(800)), {
    state: "paid",
    payoutSeq: b.entries.length,
  });
});

test("escrow must be a successful USDC transfer of the budget from the poster", () => {
  const expect = { poster: POSTER, escrow: "0.0.500", tokenId: "0.0.429274", budget: "1" };
  const transfer = (amount: number, from = POSTER) => [
    { token_id: "0.0.429274", account: from, amount: -amount },
    { token_id: "0.0.429274", account: "0.0.500", amount },
  ];
  assert.equal(
    checkEscrow({ result: "SUCCESS", token_transfers: transfer(1_000_000) }, expect),
    null,
  );
  assert.match(
    checkEscrow({ result: "SUCCESS", token_transfers: transfer(999_999) }, expect)!,
    /less/,
  );
  assert.match(
    checkEscrow({ result: "SUCCESS", token_transfers: transfer(1_000_000, "0.0.7") }, expect)!,
    /poster/,
  );
  assert.match(checkEscrow({ result: "INSUFFICIENT_TOKEN_BALANCE" }, expect)!, /INSUFFICIENT/);
  assert.match(checkEscrow(undefined, expect)!, /not found/);
});

test("transaction ids convert to the mirror node's form", () => {
  assert.equal(mirrorTxId("0.0.5@1700000000.12"), "0.0.5-1700000000-000000012");
  assert.equal(mirrorTxId(tx), "0.0.100-1800000000-000000001");
});
