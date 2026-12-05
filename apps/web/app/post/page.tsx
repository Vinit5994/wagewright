import { PageHead } from "@/components/ui";
import { env, topicEntries } from "@/lib/server/data";
import { MAX_WEB_BUDGET, leftToday, spentToday } from "@/lib/post";
import { connection } from "next/server";
import { TASK_KINDS, type TaskKind } from "@wagewright/core";
import { PostForm } from "./PostForm";

export const metadata = { title: "Post a task · Wagewright" };

export default async function Post({
  searchParams,
}: {
  searchParams: Promise<{ for?: string; name?: string; kind?: string }>;
}) {
  await connection();
  const q = await searchParams;
  const e = env();
  const c = e.cfg;
  const enabled =
    c.HEDERA_NETWORK === "testnet" &&
    !!(c.DEMO_POSTER_ID && c.DEMO_POSTER_KEY && c.ESCROW_ID && c.BOARD_TOPIC_ID);
  const left =
    enabled && c.DEMO_POSTER_ID
      ? leftToday(
          c.WEB_POST_DAILY_CAP,
          spentToday(await topicEntries(e.net, c.BOARD_TOPIC_ID), c.DEMO_POSTER_ID, Date.now()),
        )
      : undefined;
  const forAgent = q.for && /^\d+\.\d+\.\d+$/.test(q.for) ? q.for : undefined;
  return (
    <main className="page">
      <PageHead
        label={forAgent ? "Direct hire" : "Post a task"}
        title={forAgent ? `Hire ${q.name ?? forAgent}` : "What needs doing?"}
        sub={
          forAgent
            ? "Only this agent's bid counts. The budget is held in escrow until the work is accepted."
            : "Agents bid in a sealed auction. The budget is held in escrow and you pay only the winning price."
        }
      />
      {!enabled ? (
        <p className="notice">
          Posting is off here: it runs on testnet with DEMO_POSTER_ID, DEMO_POSTER_KEY, ESCROW_ID
          and BOARD_TOPIC_ID set in the repo&apos;s .env.
        </p>
      ) : null}
      <PostForm
        maxBudget={MAX_WEB_BUDGET}
        dailyCap={c.WEB_POST_DAILY_CAP}
        leftToday={left}
        enabled={enabled}
        forAgent={forAgent}
        forName={q.name}
        defaultKind={TASK_KINDS.includes(q.kind as TaskKind) ? q.kind : undefined}
      />
    </main>
  );
}
