import assert from "node:assert/strict";
import { test } from "node:test";
import { sealBid, type BoardEntry, type TopicMessage } from "@wagewright/core";
import type { SealedBid } from "@wagewright/board/bidder";
import { Wagewright, hiresByKind, type AgentDeps } from "./agent.js";
import { AgentState } from "./state.js";

const ME = "0.0.204";
const README = "0.0.211";
const POSTER = "0.0.100";
const BOARD = "0.0.900";
const T0 = 1_800_000_000;

/** A fake world: two topics, a clock, a wallet. Messages land at the current fake time. */
function world(balance = 20_000_000n, problems: string[][] = []) {
  let nowMs = T0 * 1000;
  const topics: Record<"board" | "books", BoardEntry[]> = { board: [], books: [] };
  const listeners: Record<"board" | "books", ((e: BoardEntry) => void)[]> = {
    board: [],
    books: [],
  };
  const add = (topic: "board" | "books", payer: string, message: TopicMessage) => {
    const e: BoardEntry = {
      sequence: topics[topic].length + 1,
      consensusAt: `${Math.floor(nowMs / 1000)}.${String(nowMs % 1000).padStart(3, "0")}000000`,
      payer,
      message,
    };
    topics[topic].push(e);
    listeners[topic].forEach((l) => l(e));
    return { sequence: e.sequence };
  };
  const payments: { to: string; amount: string; memo: string }[] = [];
  const hired: number[] = [];
  const deps: AgentDeps = {
    follow: (topic, onEntry) => {
      topics[topic].forEach(onEntry);
      listeners[topic].push(onEntry);
      return () => {};
    },
    seal: async (taskId, price) => {
      const salt = "a".repeat(64);
      const commitment = sealBid({ taskId, agent: ME, price, salt });
      const sealed = add("board", ME, { v: 1, type: "bid.sealed", taskId, agent: ME, commitment });
      return { taskId, agent: ME, price, salt, commitment, sealed: { txId: "", ...sealed } };
    },
    reveal: async (bid: SealedBid) =>
      add("board", ME, {
        v: 1,
        type: "bid.revealed",
        taskId: bid.taskId,
        agent: ME,
        price: bid.price,
        salt: bid.salt,
      }),
    submit: async (taskId, resultHash) =>
      add("board", ME, { v: 1, type: "result.submitted", taskId, agent: ME, resultHash }),
    postBooks: async (msg) => add("books", ME, msg),
    balanceMicros: async () => balance,
    assess: async (job) =>
      job.task.budget === "0.05"
        ? { ok: false, reason: "no README address" }
        : { ok: true, outside: "0" },
    work: async (_job, _hire, _max, attempt) => {
      hired.push(attempt);
      return { resultHash: "e".repeat(64), problems: problems[attempt - 1] ?? [] };
    },
    pay: async (to, amount, memo) => {
      payments.push({ to, amount, memo });
      return `${ME}@1800000100.00000000${payments.length}`;
    },
    findSent: async (memo) => (payments.some((p) => p.memo === memo) ? `${ME}@1.1` : undefined),
    now: () => nowMs,
  };
  return {
    deps,
    topics,
    add,
    payments,
    hired,
    advance: (sec: number) => (nowMs += sec * 1000),
    setBalance: (b: bigint) => (balance = b),
  };
}

function agentIn(w: ReturnType<typeof world>, logs: string[] = []) {
  return new Wagewright(
    {
      me: ME,
      auctioneer: BOARD,
      hires: hiresByKind({ README_REVIEWER_ID: README }),
      ours: new Set([ME, README]),
      reserveMicros: 1_000_000n,
      graceMs: 0,
      log: (l) => logs.push(l),
    },
    w.deps,
    new AgentState(":memory:"),
  );
}

const postTask = (w: ReturnType<typeof world>, taskId: string, budget: string) =>
  w.add("board", POSTER, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "readme-review",
    budget,
    deadline: new Date((T0 + 3600) * 1000).toISOString(),
    poster: POSTER,
    detailsHash: "c".repeat(64),
    escrowTx: "0.0.100@1800000000.000000001",
  });

test("the agent bids, delivers, pays its specialist and books the profit", async () => {
  const w = world();
  const logs: string[] = [];
  const agent = agentIn(w, logs);
  agent.start();
  postTask(w, "t1", "1");
  w.advance(2);
  await agent.tick();
  // Announced its mode, then sealed at cost 0.152 (0.15 fee + 0.002 Hedera fees) + 30%.
  assert.equal(w.topics.books[0]?.message?.type, "status");
  const sealed = w.topics.board.find((e) => e.message?.type === "bid.sealed");
  assert.ok(sealed);

  w.advance(30); // reveal window
  await agent.tick();
  const revealed = w.topics.board.find((e) => e.message?.type === "bid.revealed")?.message;
  assert.equal(revealed?.type === "bid.revealed" && revealed.price, "0.1976");

  w.advance(15);
  w.add("board", BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: ME, price: "0.1976" });
  await agent.tick(); // work and deliver
  assert.ok(w.topics.board.some((e) => e.message?.type === "result.submitted"));

  w.add("board", POSTER, { v: 1, type: "result.accepted", taskId: "t1", poster: POSTER });
  w.add("board", BOARD, {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: ME,
    amount: "0.1976",
    payoutTx: "0.0.900@1800000060.000000001",
    fee: "0",
    refund: "0.8024",
    refundTo: POSTER,
  });
  await agent.tick(); // pay specialist, book
  await agent.tick(); // nothing more
  agent.stop();

  assert.deepEqual(w.payments, [{ to: README, amount: "0.15", memo: "Wagewright fee t1" }]);
  const booked = w.topics.books.filter((e) => e.message?.type === "job.booked");
  assert.equal(booked.length, 1);
  const job = booked[0]!.message;
  assert.equal(job?.type === "job.booked" && job.profit, "0.0476"); // 0.1976 - 0.15
  assert.equal(job?.type === "job.booked" && job.costs.length, 1); // the reviewer pays its own model calls
  assert.equal(job?.type === "job.booked" && job.income[0]?.kind, "external");
});

test("the agent skips jobs it can't make money on", async () => {
  const w = world();
  const logs: string[] = [];
  const agent = agentIn(w, logs);
  agent.start();
  postTask(w, "cheap", "0.1");
  w.advance(2);
  await agent.tick();
  await agent.tick();
  agent.stop();
  assert.equal(w.topics.board.filter((e) => e.message?.type === "bid.sealed").length, 0);
  assert.ok(logs.some((l) => /cheap: skipped, budget 0.1 under cost/.test(l)));
});

test("the agent skips a job its specialist can't do", async () => {
  const w = world();
  const logs: string[] = [];
  const agent = agentIn(w, logs);
  agent.start();
  postTask(w, "nourl", "0.05");
  w.advance(2);
  await agent.tick();
  agent.stop();
  assert.equal(w.topics.board.filter((e) => e.message?.type === "bid.sealed").length, 0);
  assert.ok(logs.some((l) => /nourl: skipped, the README Reviewer says no README address/.test(l)));
});

test("a result that fails the agent's check is redone once, then not delivered", async () => {
  const w = world(20_000_000n, [
    ["summary is missing or too short"],
    ["summary is missing or too short"],
  ]);
  const logs: string[] = [];
  const agent = agentIn(w, logs);
  agent.start();
  postTask(w, "t2", "1");
  w.advance(2);
  await agent.tick();
  w.advance(30);
  await agent.tick();
  w.advance(15);
  w.add("board", BOARD, { v: 1, type: "task.awarded", taskId: "t2", winner: ME, price: "0.1976" });
  for (let i = 0; i < 4; i++) await agent.tick();
  agent.stop();
  assert.deepEqual(w.hired, [1, 2]);
  assert.equal(
    w.topics.board.some((e) => e.message?.type === "result.submitted"),
    false,
  );
  assert.ok(logs.some((l) => /failed its checks twice; not delivering/.test(l)));
});

test("a falling balance moves the agent through each mode, announced on the books topic", async () => {
  const w = world();
  // One day of history: 1 USDC spent per day.
  w.add("books", ME, {
    v: 1,
    type: "job.booked",
    jobId: "old",
    income: [{ what: "payout", amount: "1.2", tx: "0.0.9@1.1", kind: "external" }],
    costs: [{ what: "fee", amount: "1", tx: "0.0.9@1.2", kind: "internal" }],
    profit: "0.2",
  });
  w.advance(86_400);
  const agent = agentIn(w);
  agent.start();
  const modes: string[] = [];
  for (const usdc of [10n, 5n, 2n, 1n]) {
    w.setBalance(usdc * 1_000_000n);
    w.advance(20); // past the balance cache
    await agent.tick();
    const last = w.topics.books.at(-1)?.message;
    if (last?.type === "status") modes.push(last.mode);
  }
  agent.stop();
  assert.deepEqual(modes, ["healthy", "lean", "survival", "paused"]);
});

test("a kind only an outside agent does: it hires it at its endpoint and books an external cost", async () => {
  const w = world();
  const OUT = "0.0.700";
  const outside = {
    agent: OUT,
    role: "linkcheck",
    fee: "0.05",
    endpoint: "https://a.example/check",
    ens: "linkcheck.agents.wagewright.eth",
  };
  const hiredAt: string[] = [];
  w.deps.checkName = async (h) => ({ ok: true, outside: h.fee });
  w.deps.hireEndpoint = async (job, h) => {
    hiredAt.push(h.endpoint!);
    const tx = await w.deps.pay(h.agent, h.fee, `Wagewright hire ${job.taskId}`);
    return { resultHash: "f".repeat(64), problems: [], paid: { amount: h.fee, tx } };
  };
  const logs: string[] = [];
  const agent = new Wagewright(
    {
      me: ME,
      auctioneer: BOARD,
      hires: hiresByKind({ README_REVIEWER_ID: README }),
      directHires: () => new Map([["other", outside]]),
      ours: new Set([ME, README]),
      reserveMicros: 1_000_000n,
      graceMs: 0,
      log: (l) => logs.push(l),
    },
    w.deps,
    new AgentState(":memory:"),
  );
  agent.start();
  w.add("board", POSTER, {
    v: 1,
    type: "task.posted",
    taskId: "o1",
    kind: "other",
    budget: "0.2",
    deadline: new Date((T0 + 3600) * 1000).toISOString(),
    poster: POSTER,
    detailsHash: "c".repeat(64),
    escrowTx: "0.0.100@1800000000.000000001",
  });
  w.advance(2);
  await agent.tick();
  w.advance(30);
  await agent.tick();
  const revealed = w.topics.board.find((e) => e.message?.type === "bid.revealed")?.message;
  const price = revealed?.type === "bid.revealed" ? revealed.price : "";
  assert.ok(price, logs.join("\n"));
  w.advance(15);
  w.add("board", BOARD, { v: 1, type: "task.awarded", taskId: "o1", winner: ME, price });
  await agent.tick();
  assert.deepEqual(hiredAt, ["https://a.example/check"]);
  w.add("board", BOARD, {
    v: 1,
    type: "payout.sent",
    taskId: "o1",
    to: ME,
    amount: price,
    payoutTx: "0.0.900@1800000060.000000001",
    fee: "0",
    refund: "0",
    refundTo: POSTER,
  });
  await agent.tick();
  await agent.tick();
  agent.stop();

  // Paid once, at hire time, and never as a specialist fee.
  assert.deepEqual(w.payments, [{ to: OUT, amount: "0.05", memo: "Wagewright hire o1" }]);
  const booked = w.topics.books.find((e) => e.message?.type === "job.booked")?.message;
  assert.equal(booked?.type === "job.booked" && booked.costs[0]?.kind, "external");
  assert.equal(
    booked?.type === "job.booked" && booked.costs[0]?.what,
    "hired linkcheck.agents.wagewright.eth",
  );
});
