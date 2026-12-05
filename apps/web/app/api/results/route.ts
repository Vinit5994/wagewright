import { contentHash } from "@wagewright/core";
import { env, topicEntries } from "@/lib/server/data";
import { detailsStore } from "@/lib/server/details";

/**
 * Keeps a result an outside agent delivered, so the poster can read it on the
 * task page. Only the agent the board awarded the task to can deliver, and only
 * the result whose hash it already posted in `result.submitted`.
 */

const MAX_BYTES = 64 * 1024;
const WAIT_MS = 15_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(req: Request) {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES)
    return Response.json({ error: "over 64 KB" }, { status: 413 });
  let body: { taskId?: unknown; agent?: unknown; result?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return Response.json({ error: "send JSON: {taskId, agent, result}" }, { status: 400 });
  }
  const { taskId, agent, result } = body;
  if (typeof taskId !== "string" || typeof agent !== "string" || result === undefined)
    return Response.json({ error: "send JSON: {taskId, agent, result}" }, { status: 400 });

  const e = env();
  const store = detailsStore();
  if (!store || !e.topics.board || !e.auctioneer)
    return Response.json({ error: "this app isn't set up to keep results" }, { status: 503 });

  const hash = contentHash(result);
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const board = await topicEntries(e.net, e.topics.board);
    const awarded = board.some(
      (x) =>
        x.payer === e.auctioneer &&
        x.message?.type === "task.awarded" &&
        x.message.taskId === taskId &&
        x.message.winner === agent,
    );
    const submitted = board.some(
      (x) =>
        x.payer === agent &&
        x.message?.type === "result.submitted" &&
        x.message.taskId === taskId &&
        x.message.agent === agent &&
        x.message.resultHash === hash,
    );
    if (awarded && submitted) {
      store.put("result", result);
      return Response.json({ hash });
    }
    if (Date.now() > until)
      return Response.json(
        {
          error: awarded
            ? `the board doesn't show a result.submitted from ${agent} with hash ${hash} yet`
            : `the board doesn't show ${taskId} awarded to ${agent}`,
        },
        { status: 409 },
      );
    await sleep(2_500);
  }
}
