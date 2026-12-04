import assert from "node:assert/strict";
import { test } from "node:test";
import { replayTask, sealBid, type BoardEntry, type TopicMessage } from "@wagewright/core";
import type { NetworkInfo } from "@wagewright/hedera";
import { Board } from "./board.js";
import type { EscrowCheck, Treasury } from "./treasury.js";

const BOARD = "0.0.900";
const FEE = "0.0.901";
const POSTER = "0.0.100";
const HOUSE = "0.0.202";
const OUTSIDE = "0.0.301";
const net: NetworkInfo = {
  network: "testnet",
  mirrorNodeUrl: "http://unused",
  hashscanUrl: "http://unused",
  usdcTokenId: "0.0.429274",
};

/** A board topic whose first message is `ago` seconds old. Times below are seconds from then. */
function topic(ago: number) {
  const startSec = Math.floor(Date.now() / 1000) - ago;
  const entries: BoardEntry[] = [];
  const add = (atSec: number, payer: string, message: TopicMessage) =>
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${startSec + atSec}.000000000`,
      payer,
      message,
    });
  const post = (taskId: string, escrowTx: string) =>
    add(0, POSTER, {
      v: 1,
      type: "task.posted",
      taskId,
      kind: "x402-test",
      budget: "1",
      deadline: new Date((startSec + 3600) * 1000).toISOString(),
      poster: POSTER,
      detailsHash: "c".repeat(64),
      escrowTx,
    });
  const bid = (taskId: string, agent: string, price: string, i: number) => {
    const salt = String(i).repeat(64);
    add(2 + i, agent, {
      v: 1,
      type: "bid.sealed",
      taskId,
      agent,
      commitment: sealBid({ taskId, agent, price, salt }),
    });
    add(31 + i, agent, { v: 1, type: "bid.revealed", taskId, agent, price, salt });
  };
  return { ago, entries, add, post, bid };
}

const escrowTx = (n: number) => `0.0.100@1800000000.00000000${n}`;

function fakeTreasury(verdict: (taskId: string) => EscrowCheck = () => ({ status: "ok" })) {
  const paid: { memo: string; legs: { to: string; amount: string }[] }[] = [];
  const sent = new Map<string, string>();
  const treasury: Treasury = {
    verifyEscrow: async (task) => verdict(task.taskId),
    findSent: async (memo) => sent.get(memo),
    pay: async (legs, memo) => {
      const tx = `0.0.900@1800000001.00000000${paid.length}`;
      paid.push({ memo, legs });
      sent.set(memo, tx);
      return tx;
    },
  };
  return { treasury, paid, sent };
}

/** Starts a board on the topic; whatever it posts lands 20 s before now. */
function run(t: ReturnType<typeof topic>, treasury: Treasury) {
  const posted: TopicMessage[] = [];
  let deliver: (entry: BoardEntry) => void = () => {};
  const board = new Board({
    net,
    boardTopicId: "0.0.1",
    auctioneerId: BOARD,
    boardFeeId: FEE,
    houseAgents: new Set([HOUSE]),
    treasury,
    follow: (onEntry) => {
      deliver = onEntry;
      t.entries.forEach(onEntry);
      return () => {};
    },
    post: async (msg) => {
      posted.push(msg);
      t.add(t.ago - 20, BOARD, msg);
      deliver(t.entries.at(-1)!);
      return { sequence: t.entries.length };
    },
    log: () => {},
  });
  board.start();
  /** Adds a message the way the mirror node would deliver it. */
  const arrive = (atSec: number, payer: string, msg: TopicMessage) => {
    t.add(atSec, payer, msg);
    deliver(t.entries.at(-1)!);
  };
  return { board, posted, arrive, stop: () => board.stop() };
}

test("awards a funded task once, matching the replay, and skips sample tasks", async () => {
  const t = topic(120);
  t.post("t1", escrowTx(1));
  t.bid("t1", "0.0.201", "0.35", 1);
  t.bid("t1", HOUSE, "0.2", 2);
  t.post("check-sample", escrowTx(2));
  const r = run(t, fakeTreasury().treasury);
  await r.board.tick();
  await r.board.tick();
  r.stop();

  assert.deepEqual(r.posted, [
    { v: 1, type: "task.awarded", taskId: "t1", winner: HOUSE, price: "0.2" },
  ]);
  const now = BigInt(Date.now()) * 1_000_000n;
  assert.equal(replayTask(t.entries, "t1", BOARD, now).matches, true);
});

test("an accepted result pays the winner, the board fee and the poster's change in one transfer", async () => {
  const t = topic(300);
  t.post("t1", escrowTx(1));
  t.bid("t1", OUTSIDE, "0.4", 1);
  t.bid("t1", HOUSE, "0.5", 2);
  const { treasury, paid } = fakeTreasury();
  const r = run(t, treasury);
  await r.board.tick(); // award, posted at 280
  r.arrive(285, OUTSIDE, {
    v: 1,
    type: "result.submitted",
    taskId: "t1",
    agent: OUTSIDE,
    resultHash: "d".repeat(64),
  });
  r.arrive(288, POSTER, { v: 1, type: "result.accepted", taskId: "t1", poster: POSTER });
  await r.board.tick(); // payout
  await r.board.tick(); // nothing left to do
  r.stop();

  assert.deepEqual(paid, [
    {
      memo: "Wagewright payout t1",
      legs: [
        { to: OUTSIDE, amount: "0.36" },
        { to: FEE, amount: "0.04" },
        { to: POSTER, amount: "0.6" },
      ],
    },
  ]);
  assert.equal(r.posted.length, 2);
  assert.deepEqual(r.posted[1], {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: OUTSIDE,
    amount: "0.36",
    payoutTx: "0.0.900@1800000001.000000000",
    fee: "0.04",
    refund: "0.6",
    refundTo: POSTER,
  });
});

test("a task with no bids is refunded in full, and a restart doesn't pay twice", async () => {
  const t = topic(200);
  t.post("t1", escrowTx(1));
  const { treasury, paid, sent } = fakeTreasury();
  sent.set("Wagewright refund t1", "0.0.900@1800000000.000000099"); // sent before a restart
  const r = run(t, treasury);
  await r.board.tick();
  await r.board.tick();
  r.stop();
  assert.equal(paid.length, 0);
  assert.deepEqual(r.posted, [
    {
      v: 1,
      type: "task.expired",
      taskId: "t1",
      reason: "no-bids",
      refund: "1",
      refundTo: POSTER,
      refundTx: "0.0.900@1800000000.000000099",
    },
  ]);
});

test("unfunded tasks and reused escrow transfers get no award and no money", async () => {
  const t = topic(120);
  t.post("bad", escrowTx(1));
  t.bid("bad", HOUSE, "0.2", 1);
  t.post("good", escrowTx(2));
  t.bid("good", HOUSE, "0.2", 2);
  t.post("copy", escrowTx(2)); // same escrow transfer as "good"
  t.bid("copy", HOUSE, "0.2", 3);
  const { treasury, paid } = fakeTreasury((id) =>
    id === "bad"
      ? { status: "bad", reason: "escrow received less than the budget" }
      : { status: "ok" },
  );
  const r = run(t, treasury);
  await r.board.tick();
  await r.board.tick();
  r.stop();
  assert.deepEqual(
    r.posted.map((m) => (m.type === "task.awarded" ? m.taskId : m.type)),
    ["good"],
  );
  assert.equal(paid.length, 0);
});
