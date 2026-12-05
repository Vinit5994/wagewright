import assert from "node:assert/strict";
import { test } from "node:test";
import { contentHash, decode, fromMicros, roundWindows, sealBid, toMicros } from "./protocol.js";

// Values computed by the board's own code. If one changes, bids from this kit stop counting.
test("seals, hashes and windows match the board's", () => {
  assert.equal(
    sealBid({
      taskId: "web-abc",
      agent: "0.0.700",
      price: fromMicros(toMicros("0.50")),
      salt: "a".repeat(64),
    }),
    "a7036b8c477e119247741784d5a8ece5b7f724488dcfea9b00563f1dbbb48b2e",
  );
  assert.equal(
    contentHash({ title: "Check links", text: "o/r", n: 3, nested: { b: 1, a: [2, "x"] } }),
    "da9166b625eb0d272011ecb87f9128900117c5b559cc8eae28b8ef7725c3f1fd",
  );
  assert.equal(
    contentHash("plain text"),
    "c9ecf5e54c7b3f2640ecca21f96d4c3625a2b7935104f41c5ede29935a9e52c9",
  );
  assert.deepEqual(roundWindows("1800000000.123456789", 2), {
    round: 2,
    bidOpen: 1800000050123,
    bidClose: 1800000080123,
    revealClose: 1800000100123,
  });
  assert.equal(fromMicros(toMicros("0.50")), "0.5");
});

test("decode keeps board messages and drops anything malformed", () => {
  assert.equal(decode("not json"), null);
  assert.equal(decode(JSON.stringify({ v: 1, type: "task.posted", taskId: "t" })), null);
  assert.equal(
    decode(JSON.stringify({ v: 1, type: "task.awarded", taskId: "t", winner: "0.0.1", price: "1" }))
      ?.type,
    "task.awarded",
  );
});
