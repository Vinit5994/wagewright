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

test("an x402 test can send a JSON body with a POST", () => {
  const base = {
    kind: "x402-test",
    title: "Pay and check our endpoint",
    budget: "1",
    minutes: "60",
    target: "https://gateway.example/v1/messages",
    method: "POST",
  };
  assert.deepEqual((parsePost(base) as { details: unknown }).details, {
    url: base.target,
    method: "POST",
  });
  assert.deepEqual(
    (parsePost({ ...base, body: ' {"max_tokens": 16} ' }) as { details: unknown }).details,
    {
      url: base.target,
      method: "POST",
      body: { max_tokens: 16 },
    },
  );
  assert.ok("error" in parsePost({ ...base, body: "{not json" }));
  assert.ok("error" in parsePost({ ...base, method: "GET", body: "{}" }), "GET takes no body");
  assert.ok("error" in parsePost({ ...base, body: JSON.stringify({ t: "x".repeat(20_000) }) }));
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
  assert.ok("error" in parsePost({ ...base, budget: "5.01" }), "over the cap");
  assert.ok("error" in parsePost({ ...base, budget: "0" }));
  assert.ok("error" in parsePost({ ...base, target: "me" }));
  assert.ok("error" in parsePost({ ...base, kind: "nope" }));
  assert.ok("error" in parsePost({ ...base, for: "linkcheck" }));
  assert.deepEqual((parsePost({ ...base, for: "0.0.9" }) as { for?: string }).for, "0.0.9");
});
