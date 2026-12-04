import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { readmeReviewer } from "./readme-reviewer.js";
import { createService } from "./service.js";
import { fakeTools } from "./testing.js";
import type { Report } from "./types.js";

test("the service estimates for free and solves each attempt once", async () => {
  const tools = fakeTools({
    pages: { "https://raw.githubusercontent.com/a/b/HEAD/README.md": "# B\n## License\nMIT" },
  });
  const stored: Report[] = [];
  const server = createService({
    hired: new Map([
      ["readme-review", { specialist: readmeReviewer, tools, fee: "0.15", account: "0.0.211" }],
    ]),
    details: (hash) => (hash === "d1" ? JSON.stringify({ repo: "a/b" }) : undefined),
    store: (r) => {
      stored.push(r);
      return `r${stored.length}`;
    },
    log: () => {},
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (route: string, body: object) =>
    (
      await fetch(`${base}${route}`, { method: "POST", body: JSON.stringify(body) })
    ).json() as Promise<Record<string, unknown>>;
  const job = {
    taskId: "t1",
    kind: "readme-review",
    budget: "1",
    detailsHash: "d1",
    maxTokens: 800,
  };

  const est = await post("/estimate", job);
  assert.equal(est.ok, true);
  assert.equal(est.fee, "0.15");
  assert.equal(tools.calls.length, 0);

  const [a, b] = await Promise.all([post("/solve", job), post("/solve", job)]);
  assert.equal(a.resultHash, "r1");
  assert.equal(b.resultHash, "r1");
  assert.equal(tools.calls.length, 1);
  const retry = await post("/solve", { ...job, attempt: 2 });
  assert.equal(retry.resultHash, "r2");

  assert.equal(
    (await post("/estimate", { ...job, kind: "ledger-audit" })).error,
    "no specialist for ledger-audit",
  );
  assert.equal((await post("/solve", { ...job, taskId: "../x" })).error, "bad taskId");
  server.close();
});
