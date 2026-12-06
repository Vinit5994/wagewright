import assert from "node:assert/strict";
import { test } from "node:test";
import { leftToday, parsePost, spentToday } from "./post";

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

test("the daily cap counts only web posts from the demo poster in the last 24 hours", () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const at = (msAgo: number) => {
    const ms = now - msAgo;
    return `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1_000_000).padStart(9, "0")}`;
  };
  const posted = (taskId: string, budget: string, payer: string, msAgo: number) => ({
    sequence: 1,
    consensusAt: at(msAgo),
    payer,
    message: {
      v: 1,
      type: "task.posted",
      taskId,
      kind: "other",
      budget,
      deadline: "2026-12-06T13:00:00.000Z",
      poster: payer,
      detailsHash: "a".repeat(64),
      escrowTx: "0.0.1@1.1",
    },
  });
  const entries = [
    posted("web-a", "1.5", "0.0.7", 60_000),
    posted("web-b", "2", "0.0.7", 23 * 3600_000),
    posted("web-old", "2", "0.0.7", 25 * 3600_000),
    posted("demo-1", "2", "0.0.7", 60_000),
    posted("web-other", "2", "0.0.8", 60_000),
    { sequence: 2, consensusAt: at(1000), payer: "0.0.7", message: null },
  ] as Parameters<typeof spentToday>[0];
  const spent = spentToday(entries, "0.0.7", now);
  assert.equal(spent, 3_500_000n);
  assert.equal(leftToday("5", spent), "1.5");
  assert.equal(leftToday("3", spent), "0");
});
