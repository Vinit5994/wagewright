import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MODE_RULES,
  dailySpendMicros,
  marginAfter,
  modeFor,
  priceBid,
  profitOf,
  runwayDays,
} from "./economics.js";

const DAY = 86_400_000;
const costs = { specialistFee: "0.15", inference: "0.01", hederaFees: "0.01" }; // 0.17

test("margin starts at 30, -5 per loss down to 10, +5 per three wins in a row", () => {
  assert.equal(marginAfter([]), 30);
  assert.equal(marginAfter(["loss"]), 25);
  assert.equal(marginAfter(Array(10).fill("loss")), 10);
  assert.equal(marginAfter(["win", "win", "win"]), 35);
  assert.equal(marginAfter(["win", "win", "loss", "win", "win"]), 25);
  assert.equal(marginAfter(Array(40).fill("win")), 60);
});

test("bid is cost plus margin plus a share of the budget left, capped at the budget", () => {
  const healthy = MODE_RULES.healthy;
  // Cost 0.17 + 30% = 0.221, plus 20% of the 0.779 left = 0.3768.
  assert.deepEqual(priceBid("1", costs, 30, healthy), { cost: "0.17", margin: 30, bid: "0.3768" });
  // A bigger budget gets a higher bid.
  assert.equal(priceBid("5", costs, 30, healthy).bid, "1.1768");
  // After losses the margin is at its floor of 10%: no share, plain cost plus 10%.
  assert.equal(priceBid("5", costs, 10, healthy).bid, "0.187");
  // Budget between cost +10% and cost +30%: bid the whole budget.
  assert.deepEqual(priceBid("0.2", costs, 30, healthy), { cost: "0.17", margin: 30, bid: "0.2" });
  // Under cost +10%: skip.
  assert.match(priceBid("0.18", costs, 30, healthy).skip!, /under cost/);
});

test("lean adds 10 points and wants 20%; survival wants 40%; paused never bids", () => {
  assert.equal(priceBid("1", costs, 30, MODE_RULES.lean).bid, "0.4666");
  assert.match(priceBid("0.2", costs, 30, MODE_RULES.lean).skip!, /20%/);
  assert.equal(priceBid("1", costs, 30, MODE_RULES.survival).bid, "0.4666");
  assert.match(priceBid("0.23", costs, 30, MODE_RULES.survival).skip!, /40%/);
  assert.match(
    priceBid("1", { ...costs, outside: "0.05" }, 30, MODE_RULES.survival).skip!,
    /outside/,
  );
  assert.match(priceBid("1", costs, 30, MODE_RULES.paused).skip!, /paused/);
});

test("daily spend counts only the window, from the first spend in it", () => {
  const now = 10 * DAY;
  const spends = [
    { atMs: now - 9 * DAY, micros: 9_000_000n }, // outside the 7-day window
    { atMs: now - 2 * DAY, micros: 1_000_000n },
    { atMs: now - DAY, micros: 1_000_000n },
  ];
  assert.equal(dailySpendMicros(spends, now), 1_000_000n);
  // A brand-new agent counts at least one day.
  assert.equal(dailySpendMicros([{ atMs: now - 1000, micros: 500_000n }], now), 500_000n);
  assert.equal(dailySpendMicros([], now), 0n);
});

test("runway sets the mode; at the reserve the agent pauses", () => {
  assert.equal(runwayDays(10_000_000n, 1_000_000n), 10);
  assert.equal(runwayDays(10_000_000n, 0n), Infinity);
  const reserve = 1_000_000n;
  assert.equal(modeFor(10_000_000n, 10, reserve), "healthy");
  assert.equal(modeFor(5_000_000n, 5, reserve), "lean");
  assert.equal(modeFor(2_000_000n, 2, reserve), "survival");
  assert.equal(modeFor(1_000_000n, 1, reserve), "paused");
  assert.equal(modeFor(500_000n, Infinity, reserve), "paused");
});

test("profit is income minus costs, and can be negative", () => {
  const tx = "0.0.1@1700000000.000000001";
  const line = (amount: string) => ({ what: "x", amount, tx, kind: "internal" as const });
  assert.equal(profitOf([line("0.221")], [line("0.15"), line("0.002")]), "0.069");
  assert.equal(profitOf([line("0.1")], [line("0.15")]), "-0.05");
});
