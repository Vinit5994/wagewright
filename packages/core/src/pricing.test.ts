import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_PRICE_MICROS, actualCostMicros, quoteCall } from "./pricing.js";

const prices = { inPerMTok: 3, outPerMTok: 15 };

test("quote charges input estimate and full max_tokens plus margin", () => {
  const q = quoteCall({ inputChars: 3000, maxTokens: 1000 }, prices, 0.2);
  assert.equal(q.tokensIn, 1000);
  assert.equal(q.tokensOut, 1000);
  assert.equal(q.costMicros, 18_000n); // 1000*3 + 1000*15 micro-USD
  assert.equal(q.priceMicros, 21_600n);
  assert.equal(q.price, "0.0216");
});

test("quote rounds input tokens up and is deterministic", () => {
  const a = quoteCall({ inputChars: 10, maxTokens: 50 }, prices, 0.1);
  const b = quoteCall({ inputChars: 10, maxTokens: 50 }, prices, 0.1);
  assert.equal(a.tokensIn, 4);
  assert.deepEqual(a, b);
});

test("quote never goes below the minimum price", () => {
  const q = quoteCall({ inputChars: 0, maxTokens: 1 }, { inPerMTok: 0.1, outPerMTok: 0.1 }, 0);
  assert.equal(q.priceMicros, MIN_PRICE_MICROS);
});

test("quote rejects a negative margin", () => {
  assert.throws(() => quoteCall({ inputChars: 1, maxTokens: 1 }, prices, -0.5));
});

test("actual cost uses real usage", () => {
  assert.equal(actualCostMicros(200, 100, prices), 2_100n);
});
