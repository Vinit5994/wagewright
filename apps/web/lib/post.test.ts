import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePost } from "./post";

test("a README review takes a repo or a GitHub link", () => {
  const ok = parsePost({
    kind: "readme-review",
    title: "Check our README",
    budget: "0.5",
    minutes: "60",
    target: "https://github.com/a/b",
  });
  assert.deepEqual(ok, {
    kind: "readme-review",
    title: "Check our README",
    budget: "0.5",
    minutes: 60,
    details: { repo: "a/b" },
  });
});

test("bad input is refused before any money moves", () => {
  const base = {
    kind: "ledger-audit",
    title: "Audit us",
    budget: "1",
    minutes: "60",
    target: "0.0.5",
    days: "7",
  };
  assert.ok(!("error" in parsePost(base)));
  assert.ok("error" in parsePost({ ...base, budget: "5" }), "over the cap");
  assert.ok("error" in parsePost({ ...base, budget: "0" }));
  assert.ok("error" in parsePost({ ...base, target: "me" }));
  assert.ok("error" in parsePost({ ...base, kind: "nope" }));
  assert.ok("error" in parsePost({ ...base, for: "linkcheck" }));
  assert.deepEqual((parsePost({ ...base, for: "0.0.9" }) as { for?: string }).for, "0.0.9");
});
