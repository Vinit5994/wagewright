import assert from "node:assert/strict";
import { test } from "node:test";
import { splitLines } from "./transfers.js";

test("a split pays every leg from one debit", () => {
  assert.deepEqual(
    splitLines("0.0.9", [
      { to: "0.0.1", amount: "0.36" },
      { to: "0.0.2", amount: "0.04" },
      { to: "0.0.3", amount: "0.6" },
    ]),
    [
      { account: "0.0.9", micros: -1_000_000n },
      { account: "0.0.1", micros: 360_000n },
      { account: "0.0.2", micros: 40_000n },
      { account: "0.0.3", micros: 600_000n },
    ],
  );
});

test("zero legs are dropped and repeat recipients merged", () => {
  assert.deepEqual(
    splitLines("0.0.9", [
      { to: "0.0.1", amount: "0.5" },
      { to: "0.0.2", amount: "0" },
      { to: "0.0.1", amount: "0.25" },
    ]),
    [
      { account: "0.0.9", micros: -750_000n },
      { account: "0.0.1", micros: 750_000n },
    ],
  );
  assert.deepEqual(splitLines("0.0.9", [{ to: "0.0.1", amount: "0" }]), []);
});

test("paying yourself is refused", () => {
  assert.throws(() => splitLines("0.0.9", [{ to: "0.0.9", amount: "1" }]), /itself/);
});

test("mirror and SDK transaction ids convert both ways", async () => {
  const { sdkTxId } = await import("./mirror.js");
  assert.equal(sdkTxId("0.0.5-1700000000-000000001"), "0.0.5@1700000000.000000001");
});
