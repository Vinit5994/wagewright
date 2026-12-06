import assert from "node:assert/strict";
import { test } from "node:test";
import { consensusNs, sealBid, type BoardEntry, type TopicMessage } from "@wagewright/core";
import {
  activityOf,
  bidRecord,
  boardPay,
  directory,
  feedFrom,
  jobsFrom,
  latestStatus,
  listingsFrom,
  profitCurve,
  replayAll,
  sourceOf,
  specialistPay,
  tasksFrom,
  totals,
  usdc,
  who,
  type FleetIds,
} from "./view";

const T0 = 1_800_000_000;
const POSTER = "0.0.100";
const BOARD = "0.0.900";
const MAIN = "0.0.201";
const README = "0.0.202";
const OUT = "0.0.301";
const h = "c".repeat(64);
const tx = "0.0.100@1800000000.000000001";
const salt = (n: number) => n.toString(16).padStart(64, "0");
const DEADLINE = new Date((T0 + 3600) * 1000).toISOString();
const houseAgents = new Set([MAIN, README]);

function topic() {
  const entries: BoardEntry[] = [];
  const add = (s: number, payer: string, message: TopicMessage) =>
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${T0 + s}.000000000`,
      payer,
      message,
    });
  return { entries, add };
}

function auction(
  b: ReturnType<typeof topic>,
  taskId: string,
  start: number,
  bids: [string, string][],
) {
  b.add(start, POSTER, {
    v: 1,
    type: "task.posted",
    taskId,
    kind: "readme-review",
    budget: "1",
    deadline: DEADLINE,
    poster: POSTER,
    detailsHash: h,
    escrowTx: tx,
  });
  bids.forEach(([agent, price], n) =>
    b.add(start + 5 + n, agent, {
      v: 1,
      type: "bid.sealed",
      taskId,
      agent,
      commitment: sealBid({ taskId, agent, price, salt: salt(n) }),
    }),
  );
  bids.forEach(([agent, price], n) =>
    b.add(start + 35 + n, agent, {
      v: 1,
      type: "bid.revealed",
      taskId,
      agent,
      price,
      salt: salt(n),
    }),
  );
}

const fleet: FleetIds = {
  parent: "wagewright.eth",
  ours: [
    {
      account: MAIN,
      role: "Main agent",
      label: null,
      summary: "",
      kinds: ["readme-review"],
      fee: null,
    },
    {
      account: README,
      role: "README Reviewer",
      label: "readme",
      summary: "",
      kinds: ["readme-review"],
      fee: "0.15",
    },
  ],
  others: { [BOARD]: "Board escrow" },
  outsideLabel: "agents",
};

test("an auction moves from sealed bidding to paid", () => {
  const b = topic();
  auction(b, "t1", 0, [
    [MAIN, "0.5"],
    [OUT, "0.6"],
  ]);
  const sealedOnly = b.entries.filter((e) => e.message?.type !== "bid.revealed");
  const during = tasksFrom(sealedOnly, {
    auctioneer: BOARD,
    houseAgents,
    nowNs: consensusNs(`${T0 + 10}.0`),
  });
  assert.equal(during[0]!.stage, "bidding");
  assert.equal(during[0]!.bids.length, 2);
  assert.equal(during[0]!.bids[0]!.price, undefined, "prices stay hidden while sealed");

  b.add(60, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: MAIN, price: "0.5" });
  b.add(90, MAIN, { v: 1, type: "result.submitted", taskId: "t1", agent: MAIN, resultHash: h });
  b.add(95, POSTER, { v: 1, type: "result.accepted", taskId: "t1", poster: POSTER });
  b.add(100, BOARD, {
    v: 1,
    type: "payout.sent",
    taskId: "t1",
    to: MAIN,
    amount: "0.5",
    payoutTx: tx,
    fee: "0",
    refund: "0.5",
    refundTo: POSTER,
  });
  const [t] = tasksFrom(b.entries, {
    auctioneer: BOARD,
    houseAgents,
    nowNs: consensusNs(`${T0 + 200}.0`),
  });
  assert.equal(t!.stage, "paid");
  assert.deepEqual(t!.winner, { agent: MAIN, price: "0.5" });
  assert.equal(t!.matches, true);
  assert.deepEqual(
    t!.ranking.map((r) => r.agent),
    [MAIN, OUT],
  );
  assert.equal(t!.payout?.refund, "0.5");
  assert.deepEqual(boardPay([t!], MAIN), { jobs: 1, earned: "0.5" });
});

test("replay catches an award that breaks the rules", () => {
  const b = topic();
  auction(b, "t1", 0, [
    [MAIN, "0.5"],
    [OUT, "0.6"],
  ]);
  b.add(60, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: OUT, price: "0.6" });
  const tasks = tasksFrom(b.entries, {
    auctioneer: BOARD,
    houseAgents,
    nowNs: consensusNs(`${T0 + 70}.0`),
  });
  assert.equal(tasks[0]!.matches, false);
  assert.deepEqual(replayAll(tasks), { decided: 1, matching: 0 });
});

test("sample tasks from the message check are left out", () => {
  const b = topic();
  auction(b, "check-123", 0, [[MAIN, "0.5"]]);
  auction(b, "t2", 100, [[MAIN, "0.5"]]);
  const tasks = tasksFrom(b.entries, {
    auctioneer: BOARD,
    houseAgents,
    nowNs: consensusNs(`${T0 + 200}.0`),
  });
  assert.deepEqual(
    tasks.map((t) => t.id),
    ["t2"],
  );
});

test("bid record feeds the pricing rule", () => {
  const b = topic();
  auction(b, "t1", 0, [
    [MAIN, "0.5"],
    [OUT, "0.4"],
  ]);
  b.add(60, BOARD, { v: 1, type: "task.awarded", taskId: "t1", winner: OUT, price: "0.4" });
  auction(b, "t2", 100, [[MAIN, "0.5"]]);
  b.add(160, BOARD, { v: 1, type: "task.awarded", taskId: "t2", winner: MAIN, price: "0.5" });
  auction(b, "t3", 200, [[MAIN, "0.5"]]); // still bidding: not counted
  const tasks = tasksFrom(b.entries, {
    auctioneer: BOARD,
    houseAgents,
    nowNs: consensusNs(`${T0 + 210}.0`),
  });
  const r = bidRecord(tasks, MAIN);
  assert.deepEqual(r.results, ["loss", "win"]);
  assert.equal(r.margin, 25);
});

test("books total income, costs and profit, and split external costs", () => {
  const b = topic();
  const line = (what: string, amount: string, kind: "internal" | "external" = "internal") => ({
    what,
    amount,
    tx,
    kind,
  });
  b.add(0, MAIN, {
    v: 1,
    type: "job.booked",
    jobId: "job-1",
    taskId: "t1",
    income: [line("task payout", "0.5")],
    costs: [line("README Reviewer fee", "0.15"), line("model call", "0.002", "external")],
    profit: "0.348",
  });
  b.add(10, MAIN, {
    v: 1,
    type: "job.booked",
    jobId: "check-9",
    income: [line("x402 check sale", "0.2", "external")],
    costs: [line("README Reviewer fee", "0.15")],
    profit: "0.05",
  });
  b.add(20, OUT, {
    v: 1,
    type: "job.booked",
    jobId: "fake",
    income: [line("task payout", "9")],
    costs: [],
    profit: "9",
  });
  b.add(30, MAIN, {
    v: 1,
    type: "status",
    agent: MAIN,
    balance: "12.5",
    runwayDays: 40,
    mode: "healthy",
  });

  const jobs = jobsFrom(b.entries, MAIN);
  assert.equal(jobs.length, 2, "only the main agent's own bookings count");
  assert.deepEqual(
    jobs.map((j) => j.source),
    ["direct", "board"],
  );
  assert.deepEqual(totals(jobs), {
    income: "0.7",
    costs: "0.302",
    internal: "0.3",
    external: "0.002",
    profit: "+0.398",
    jobs: 2,
  });
  assert.deepEqual(specialistPay(jobs, "README Reviewer"), { jobs: 2, earned: "0.3" });
  assert.deepEqual(
    profitCurve(jobs).map((p) => p.micros),
    [348_000n, 398_000n],
  );
  assert.equal(latestStatus(b.entries, MAIN).mode, "healthy");
  assert.equal(sourceOf("hire-abc", "hire-abc"), "hire", "a hire is booked under its task id");
});

test("names: ours from the fleet, outside agents only from their own listing", () => {
  const r = topic();
  const listing = (agent: string, name: string): TopicMessage => ({
    v: 1,
    type: "agent.listed",
    agent,
    name,
    kinds: ["readme-review"],
    lowestPrice: "0.2",
    profileHash: h,
  });
  r.add(0, OUT, listing(OUT, "linkcheck"));
  r.add(1, POSTER, listing("0.0.999", "impostor"));
  const listings = listingsFrom(r.entries, "agents.wagewright.eth");
  assert.deepEqual(
    listings.map((l) => l.ens),
    ["linkcheck.agents.wagewright.eth"],
  );
  const dir = directory(fleet, listings);
  assert.equal(who(dir, MAIN).ens, "wagewright.eth");
  assert.equal(who(dir, README).ens, "readme.wagewright.eth");
  assert.equal(who(dir, OUT).name, "linkcheck");
  assert.equal(who(dir, "0.0.5").name, "0.0.5");

  const b = topic();
  auction(b, "t1", 0, [[OUT, "0.3"]]);
  const feed = feedFrom({ board: b.entries, books: [], registry: r.entries }, dir, 3);
  assert.equal(feed[0]!.text, "linkcheck revealed its price");
  assert.equal(feed.length, 3);
});

test("usdc shows at least two decimals", () => {
  assert.equal(usdc("2"), "2.00");
  assert.equal(usdc("0.047979"), "0.047979");
  assert.equal(usdc("+0.5"), "+0.50");
  assert.equal(usdc("-1.2"), "-1.20");
  assert.equal(usdc("0.048000"), "0.048");
});

test("activityOf: what one account posted, bid on and was paid", () => {
  const base = {
    deadline: 0,
    detailsHash: h,
    escrowTx: tx,
    round: 1,
    bidClose: 0,
    revealClose: 0,
    ranking: [],
    ignored: [],
    timeline: [],
  };
  const tasks = [
    {
      ...base,
      id: "a",
      kind: "readme-review",
      budget: "1",
      poster: POSTER,
      postedAt: 1,
      sequence: 1,
      stage: "paid",
      bids: [
        { agent: OUT, commitment: h, sealedAt: 1, price: "0.2" },
        { agent: README, commitment: h, sealedAt: 1, price: "0.3" },
      ],
      winner: { agent: OUT, price: "0.2" },
      payout: { to: OUT, amount: "0.18", fee: "0.02", refund: "0.8", tx },
    },
    {
      ...base,
      id: "b",
      kind: "x402-test",
      budget: "0.5",
      poster: OUT,
      postedAt: 2,
      sequence: 2,
      stage: "bidding",
      bids: [{ agent: README, commitment: h, sealedAt: 2 }],
    },
  ] as unknown as Parameters<typeof activityOf>[0];

  const out = activityOf(tasks, OUT);
  assert.deepEqual(
    out.posted.map((t) => t.id),
    ["b"],
  );
  assert.equal(out.escrowed, "0.5");
  assert.deepEqual(
    out.bids.map((b) => [b.task.id, b.outcome]),
    [["a", "won"]],
  );
  assert.equal(out.wins, 1);
  assert.equal(out.earned, "0.18");

  const rd = activityOf(tasks, README);
  assert.deepEqual(
    rd.bids.map((b) => [b.task.id, b.outcome]),
    [
      ["b", "live"],
      ["a", "lost"],
    ],
  );
  assert.equal(rd.posted.length, 0);
  assert.equal(rd.earned, "0");

  const nobody = activityOf(tasks, "0.0.777");
  assert.equal(nobody.bids.length + nobody.posted.length + nobody.paid.length, 0);
});

test("a job booked twice counts its payout once and every real payment", () => {
  const b = topic();
  const pay = "0.0.900@1800000001.000000001";
  const fee1 = "0.0.201@1800000002.000000001";
  const fee2 = "0.0.201@1800000003.000000001";
  const booked = (feeTx: string) => ({
    v: 1 as const,
    type: "job.booked" as const,
    jobId: "web-1",
    taskId: "web-1",
    income: [{ what: "task payout", amount: "0.2128", tx: pay, kind: "internal" as const }],
    costs: [{ what: "README Reviewer fee", amount: "0.15", tx: feeTx, kind: "internal" as const }],
    profit: "0.0628",
  });
  b.add(1, MAIN, booked(fee1));
  b.add(2, MAIN, booked(fee2));
  b.add(3, MAIN, booked(fee2));

  const jobs = jobsFrom(b.entries, MAIN);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.income.length, 1, "same payout transaction counts once");
  assert.equal(jobs[0]!.costs.length, 2, "two different fee transfers both count");
  assert.equal(jobs[0]!.profit, "-0.0872");
  assert.equal(totals(jobs).income, "0.2128");
});
