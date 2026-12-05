import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardEntry, TopicMessage } from "@wagewright/core";
import type { Hire } from "./agent.js";
import { directHires, endpointRefusal, hireByEndpoint, type EndpointIO } from "./direct.js";
import type { Job } from "./view.js";

const OUT = "0.0.700";
const OTHER = "0.0.701";

const entry = (sequence: number, payer: string, message: TopicMessage): BoardEntry => ({
  sequence,
  consensusAt: `1800000000.00000000${sequence}`,
  payer,
  message,
});

const listing = (
  agent: string,
  name: string,
  price: string,
  endpoint?: string,
  kinds: ("other" | "readme-review")[] = ["other"],
): TopicMessage => ({
  v: 1,
  type: "agent.listed",
  agent,
  name,
  kinds,
  lowestPrice: price,
  ...(endpoint ? { endpoint } : {}),
  profileHash: "a".repeat(64),
});

const opts = {
  ours: new Set(["0.0.204"]),
  covered: new Set(["readme-review" as const]),
  outsideParent: "agents.wagewright.eth",
};

test("only public https endpoints count, unless local ones are turned on", () => {
  assert.equal(endpointRefusal("https://api.example.com/check"), undefined);
  assert.equal(endpointRefusal("http://api.example.com/check"), "not https");
  assert.equal(endpointRefusal("http://localhost:4610/check"), "a local address");
  assert.equal(endpointRefusal("http://localhost:4610/check", true), undefined);
  assert.equal(endpointRefusal("https://10.0.0.5/x"), "a private address");
  assert.equal(endpointRefusal("https://192.168.1.2/x"), "a private address");
  assert.equal(endpointRefusal("https://[fd00::1]/x"), "a private address");
  assert.equal(endpointRefusal("https://box.internal/x"), "a private host");
  assert.equal(endpointRefusal("https://u:p@api.example.com/x"), "has a user name in it");
  assert.equal(endpointRefusal("not a url"), "not a web address");
});

test("direct hires: own listings with an endpoint, cheapest per kind, ours and covered kinds left out", () => {
  const registry = [
    entry(1, OUT, listing(OUT, "linkcheck", "0.05", "https://a.example/check")),
    entry(2, OTHER, listing(OTHER, "cheaper", "0.04", "https://b.example/check")),
    // Someone else listing OUT's account doesn't count.
    entry(3, OTHER, listing(OUT, "fake", "0.01", "https://evil.example/")),
    // No endpoint: bids only.
    entry(4, "0.0.702", listing("0.0.702", "bidder", "0.01")),
    // Our own account, and a kind our team covers.
    entry(5, "0.0.204", listing("0.0.204", "us", "0.01", "https://c.example/")),
    entry(6, "0.0.703", listing("0.0.703", "rr", "0.01", "https://d.example/", ["readme-review"])),
  ];
  const hires = directHires(registry, opts);
  assert.deepEqual([...hires.keys()], ["other"]);
  assert.deepEqual(hires.get("other"), {
    agent: OTHER,
    role: "cheaper",
    fee: "0.04",
    endpoint: "https://b.example/check",
    ens: "cheaper.agents.wagewright.eth",
  });

  // A later listing from the same account replaces its earlier one.
  registry.push(entry(7, OTHER, listing(OTHER, "cheaper", "0.09")));
  assert.equal(directHires(registry, opts).get("other")?.agent, OUT);
});

const hire: Hire = {
  agent: OUT,
  role: "linkcheck",
  fee: "0.05",
  endpoint: "https://a.example/check",
  ens: "linkcheck.agents.wagewright.eth",
};

const job = {
  taskId: "t9",
  phase: "work-due",
  postedAt: "1800000000.000000001",
  task: {
    v: 1,
    type: "task.posted",
    taskId: "t9",
    kind: "other",
    budget: "0.2",
    deadline: new Date().toISOString(),
    poster: "0.0.100",
    detailsHash: "c".repeat(64),
    escrowTx: "0.0.100@1.1",
  },
} as Job;

function io(answers: Response[], paidAnswers: Response[] = []) {
  const calls: { url: string; body: unknown; paying?: { max: string; payTo: string } }[] = [];
  const payments: { to: string; amount: string; memo: string }[] = [];
  const kept: unknown[] = [];
  const x: EndpointIO = {
    details: () => ({ repo: "o/r" }),
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return answers.shift()!;
    }) as typeof fetch,
    payingFetch: (max, payTo) =>
      (async (url: string, init?: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init?.body)), paying: { max, payTo } });
        return paidAnswers.shift()!;
      }) as typeof fetch,
    terms: (_res, body) => (JSON.parse(body) as { accepts: never[] }).accepts,
    settledTx: (res) => res.headers.get("x-tx") ?? undefined,
    pay: async (to, amount, memo) => {
      payments.push({ to, amount, memo });
      return "0.0.204@1.2";
    },
    findSent: async (memo) => (payments.some((p) => p.memo === memo) ? "0.0.204@1.2" : undefined),
    keep: (r) => {
      kept.push(r);
      return "e".repeat(64);
    },
    network: "hedera:testnet",
    usdc: "0.0.429274",
  };
  return { x, calls, payments, kept };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

test("a plain API gets the task, answers, and is paid its listed price after", async () => {
  const w = io([json({ checked: 12, broken: [] })]);
  const done = await hireByEndpoint(job, hire, w.x);
  assert.deepEqual(done.problems, []);
  assert.equal(done.resultHash, "e".repeat(64));
  assert.deepEqual(done.paid, { amount: "0.05", tx: "0.0.204@1.2" });
  assert.deepEqual(w.payments, [{ to: OUT, amount: "0.05", memo: "Wagewright hire t9" }]);
  assert.deepEqual(w.calls[0]?.body, {
    task: { id: "t9", kind: "other", budget: "0.2", details: { repo: "o/r" } },
    from: "Wagewright",
  });
  assert.deepEqual((w.kept[0] as { answer: unknown }).answer, { checked: 12, broken: [] });

  // A second run (after a restart) finds the payment and doesn't pay again.
  const again = io([json({ checked: 12, broken: [] })]);
  again.payments.push(...w.payments);
  await hireByEndpoint(job, hire, again.x);
  assert.equal(again.payments.length, 1);
});

test("an x402 API is paid what it asks, when that fits its listing", async () => {
  const asks = {
    accepts: [{ amount: "40000", payTo: OUT, asset: "0.0.429274", network: "hedera:testnet" }],
  };
  const w = io([json(asks, 402)], [json({ ok: true }, 200, { "x-tx": "0.0.204@9.9" })]);
  const done = await hireByEndpoint(job, hire, w.x);
  assert.deepEqual(done.problems, []);
  assert.deepEqual(done.paid, { amount: "0.04", tx: "0.0.204@9.9" });
  assert.deepEqual(w.calls[1]?.paying, { max: "0.05", payTo: OUT });
  assert.equal(w.payments.length, 0);
});

test("an x402 API asking more than its listing, or to another account, isn't paid", async () => {
  for (const ask of [
    { amount: "60000", payTo: OUT, asset: "0.0.429274", network: "hedera:testnet" },
    { amount: "40000", payTo: OTHER, asset: "0.0.429274", network: "hedera:testnet" },
    { amount: "40000", payTo: OUT, asset: "0.0.1", network: "hedera:testnet" },
  ]) {
    const w = io([json({ accepts: [ask] }, 402)]);
    const done = await hireByEndpoint(job, hire, w.x);
    assert.equal(done.resultHash, "");
    assert.match(done.problems[0]!, /asked for/);
    assert.equal(w.calls.length, 1);
    assert.equal(w.payments.length, 0);
  }
});

test("an endpoint that fails or answers nothing isn't paid", async () => {
  for (const res of [new Response("down", { status: 500 }), new Response("  ", { status: 200 })]) {
    const w = io([res]);
    const done = await hireByEndpoint(job, hire, w.x);
    assert.equal(done.resultHash, "");
    assert.equal(done.problems.length, 1);
    assert.equal(w.payments.length, 0);
  }
});
