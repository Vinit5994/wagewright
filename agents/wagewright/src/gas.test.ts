import assert from "node:assert/strict";
import { test } from "node:test";
import type { TopicMessage } from "@wagewright/core";
import { GasKeeper, type GasDeps } from "./gas.js";

function keeper(hbar: number, usdc: string, opts: { quoteFails?: boolean } = {}) {
  let now = 1_000_000;
  const swaps: [bigint, bigint][] = [];
  const posted: TopicMessage[] = [];
  const logs: string[] = [];
  const deps: GasDeps = {
    hbarTinybars: async () => BigInt(Math.round(hbar * 1e8)),
    usdcMicros: async () => BigInt(Math.round(Number(usdc) * 1e6)),
    quote: async (usdcIn) => {
      if (opts.quoteFails) throw new Error("no pool");
      return { tinybarsOut: usdcIn * 500n }; // 0.5 USDC -> 2.5 HBAR
    },
    swap: async (usdcIn, min) => (swaps.push([usdcIn, min]), { swapTx: "0.0.1@1.1" }),
    postBooks: async (m) => (posted.push(m), { sequence: posted.length }),
    now: () => now,
    log: (l) => void logs.push(l),
  };
  const k = new GasKeeper(
    { minHbar: 3, swapUsdc: "0.5", reserveMicros: 1_000_000n, cooldownMs: 60_000 },
    deps,
  );
  return { k, swaps, posted, logs, later: (ms: number) => (now += ms) };
}

test("enough HBAR: no swap", async () => {
  const g = keeper(5, "10");
  assert.equal((await g.k.check()).action, "none");
  assert.equal(g.swaps.length, 0);
});

test("low HBAR: swaps USDC with 3% slippage and books an external cost, then cools down", async () => {
  const g = keeper(1, "10");
  const step = await g.k.check();
  assert.equal(step.action, "swapped");
  assert.deepEqual(g.swaps, [[500_000n, 242_500_000n]]);
  const m = g.posted[0];
  assert.equal(m?.type, "job.booked");
  if (m?.type !== "job.booked") return;
  assert.deepEqual(m.income, []);
  assert.equal(m.costs[0]?.kind, "external");
  assert.equal(m.profit, "-0.5");
  assert.equal((await g.k.check()).action, "none");
  g.later(61_000);
  assert.equal((await g.k.check()).action, "swapped");
});

test("never dips into the USDC reserve, and a missing pool is logged once", async () => {
  const low = keeper(1, "1.2");
  assert.equal((await low.k.check()).action, "none");
  assert.equal(low.swaps.length, 0);
  const g = keeper(1, "10", { quoteFails: true });
  await g.k.check();
  g.later(61_000);
  await g.k.check();
  assert.equal(g.logs.length, 1);
  assert.match(g.logs[0]!, /no pool/);
});
