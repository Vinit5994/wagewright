import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyState, fetchDetails, plan, type PlanOptions } from "./bidder.js";
import type { Entry } from "./mirror.js";
import { canonicalJson, sha256Hex, type BoardMessage } from "./protocol.js";

const ME = "0.0.700";
const BOARD = "0.0.214";
const POSTED_S = 1_800_000_000;
const at = (offsetMs: number) => POSTED_S * 1000 + offsetMs;

let seq = 0;
const entry = (payer: string, message: BoardMessage, offsetMs = 0): Entry => ({
  sequence: ++seq,
  consensusAt: `${POSTED_S + Math.floor(offsetMs / 1000)}.${String((offsetMs % 1000) * 1_000_000).padStart(9, "0")}`,
  payer,
  message,
});

const posted = (over: Record<string, unknown> = {}) =>
  entry("0.0.100", {
    v: 1,
    type: "task.posted",
    taskId: "t1",
    kind: "other",
    budget: "0.2",
    deadline: new Date(at(3_600_000)).toISOString(),
    poster: "0.0.100",
    detailsHash: "c".repeat(64),
    escrowTx: "0.0.100@1.1",
    ...over,
  } as BoardMessage);

const opts: PlanOptions = {
  agent: ME,
  auctioneer: BOARD,
  kinds: ["other"],
  price: () => "0.05",
};

test("seals in the bid window, then reveals after it closes", () => {
  const entries = [posted()];
  const state = emptyState();
  const [seal] = plan(entries, state, opts, at(5_000));
  assert.equal(seal?.do, "seal");
  assert.equal(seal?.do === "seal" && seal.price, "0.05");

  // Too close to the end of the window: no bid.
  assert.deepEqual(plan(entries, state, opts, at(27_000)), []);

  state.bids.t1 = { round: 1, price: "0.05", salt: "a".repeat(64) };
  assert.deepEqual(plan(entries, state, opts, at(20_000)), []); // window still open
  assert.equal(plan(entries, state, opts, at(32_000))[0]?.do, "reveal");
  state.bids.t1.revealed = true;
  assert.deepEqual(plan(entries, state, opts, at(40_000)), []);
});

test("skips kinds it doesn't do, direct hires of others, and budgets under its price", () => {
  assert.deepEqual(plan([posted({ kind: "ledger-audit" })], emptyState(), opts, at(5_000)), []);
  assert.deepEqual(plan([posted({ for: "0.0.999" })], emptyState(), opts, at(5_000)), []);
  assert.deepEqual(plan([posted({ budget: "0.01" })], emptyState(), opts, at(5_000)), []);
  // Someone else posting a task in the poster's name doesn't count.
  const fake = posted();
  fake.payer = "0.0.666";
  assert.deepEqual(plan([fake], emptyState(), opts, at(5_000)), []);
});

test("works on a task only when the board's award names it, once", () => {
  const p = [
    posted(),
    entry(
      ME,
      { v: 1, type: "bid.revealed", taskId: "t1", agent: ME, price: "0.05", salt: "a".repeat(64) },
      31_000,
    ),
  ];
  const award = (payer: string, winner: string) =>
    entry(payer, { v: 1, type: "task.awarded", taskId: "t1", winner, price: "0.05" }, 52_000);
  const state = emptyState();
  state.bids.t1 = { round: 1, price: "0.05", salt: "a".repeat(64), revealed: true };

  assert.deepEqual(plan([...p, award("0.0.555", ME)], state, opts, at(60_000)), []); // not the board
  assert.deepEqual(plan([...p, award(BOARD, "0.0.701")], state, opts, at(60_000)), []); // someone else
  assert.equal(plan([...p, award(BOARD, ME)], state, opts, at(60_000))[0]?.do, "work");

  state.done.t1 = "e".repeat(64);
  assert.deepEqual(plan([...p, award(BOARD, ME)], state, opts, at(60_000)), []);
});

test("details are checked against the hash on the board", async () => {
  const value = { title: "x", text: "hello" };
  const hash = sha256Hex(canonicalJson(value));
  const serve = (body: string) =>
    (async () => new Response(JSON.stringify({ body }))) as unknown as typeof fetch;
  assert.deepEqual(await fetchDetails("https://app", hash, serve(JSON.stringify(value))), value);
  await assert.rejects(fetchDetails("https://app", hash, serve('{"title":"y"}')), /don't match/);
});
