import assert from "node:assert/strict";
import { test } from "node:test";
import { readmeChecks, readmeReviewer, readmeTarget } from "./readme-reviewer.js";
import { finishText } from "./types.js";
import { fakeTools } from "./testing.js";

const GOOD = `# Demo app
## How it works
Agents bid.
## Quick start
\`\`\`bash
pnpm install
\`\`\`
## Built with
Hedera
Demo: https://youtu.be/abc
Board topic https://hashscan.io/testnet/topic/0.0.11725219
## License
MIT`;

const task = (details: unknown) => ({
  taskId: "t1",
  kind: "readme-review" as const,
  budget: "1",
  details,
  maxTokens: 1500,
});

test("a complete README meets every check", () => {
  const checks = readmeChecks(GOOD);
  assert.deepEqual(
    checks.map((c) => [c.id, c.status]),
    [
      ["setup", "met"],
      ["architecture", "met"],
      ["demo", "met"],
      ["deployed", "met"],
      ["stack", "met"],
      ["license", "met"],
    ],
  );
});

test("a thin README fails the checks it misses", () => {
  const checks = readmeChecks("# Thing\nIt does stuff.\n## Install\nRun it.");
  const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
  assert.equal(byId.setup, "not-met"); // a setup section with no commands
  assert.equal(byId.demo, "not-met");
  assert.equal(byId.license, "not-met");
});

test("only a public repo or an https address is a target", () => {
  assert.deepEqual(
    (readmeTarget({ repo: "hashgraph/hedera-agent-kit-js" }) as { subject: string }).subject,
    "github.com/hashgraph/hedera-agent-kit-js",
  );
  assert.equal(typeof readmeTarget({ url: "http://example.com/README.md" }), "string");
  assert.equal(typeof readmeTarget({ repo: "../../etc" }), "string");
  assert.equal(typeof readmeTarget(null), "string");
});

test("the reviewer reads the README, pays for one model call and passes its own checklist", async () => {
  const tools = fakeTools({
    pages: { "https://raw.githubusercontent.com/a/b/HEAD/README.md": GOOD },
  });
  const est = readmeReviewer.estimate(task({ repo: "a/b" }), tools);
  assert.equal(est.ok, true);
  const report = await readmeReviewer.solve(task({ repo: "a/b" }), tools);
  assert.equal(report.verdict, "pass");
  assert.equal(report.spend.length, 1);
  assert.match(tools.calls[0]!.messages[0]!.content, /<untrusted>/);
  assert.deepEqual(readmeReviewer.checklist(report), []);
});

test("a missing README is reported honestly, without a model call", async () => {
  const tools = fakeTools({});
  const report = await readmeReviewer.solve(task({ repo: "a/private" }), tools);
  assert.equal(report.verdict, "fail");
  assert.equal(tools.calls.length, 0);
  assert.deepEqual(readmeReviewer.checklist(report), []);
});

test("a summary that ran out of tokens ends at its last full sentence", () => {
  assert.equal(finishText("It works. The fix is to add a demo", true), "It works.");
  assert.equal(finishText("1. Add a demo.\n2. Add a stack secti", true), "1. Add a demo.");
  assert.equal(finishText("Complete answer.", true), "Complete answer.");
  assert.equal(finishText("  no cut here  "), "no cut here");
});
