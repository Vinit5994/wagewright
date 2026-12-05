import Link from "next/link";
import {
  BID_WINDOW_MS,
  DISPUTE_WINDOW_MS,
  REVEAL_WINDOW_MS,
  TASK_KINDS,
  type TaskKind,
} from "@wagewright/core";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Countdown } from "@/components/Countdown";
import { Ago, Empty, Notice, PageHead } from "@/components/ui";
import { snapshot } from "@/lib/server/data";
import { taskTitle } from "@/lib/server/details";
import { KIND_LABEL, STAGE_LABEL, isLive, usdc, who, type TaskView } from "@/lib/view";
import { stageProgress } from "@/lib/stages";

export const metadata = { title: "Board · Wagewright" };

type Look = "live" | "ours" | "listed" | "open";

function lookOf(t: TaskView, houseAgents: ReadonlySet<string>): Look {
  if (isLive(t)) return "live";
  if (!t.winner) return "open";
  return houseAgents.has(t.winner.agent) ? "ours" : "listed";
}

export default async function Board({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string }>;
}) {
  const { kind: raw } = await searchParams;
  const kind = TASK_KINDS.includes(raw as TaskKind) ? (raw as TaskKind) : undefined;
  const snap = await snapshot();
  const e = snap.env;
  const live = snap.tasks.filter(isLive);
  const doneToday = snap.tasks.filter(
    (t) => t.stage === "paid" && snap.nowMs - t.postedAt < 86_400_000,
  );
  const bidders = new Set(
    snap.tasks
      .filter((t) => snap.nowMs - t.postedAt < 86_400_000)
      .flatMap((t) => t.bids.map((b) => b.agent)),
  );
  const shown = snap.tasks.filter((t) => !kind || t.kind === kind);

  return (
    <main className="page">
      <AutoRefresh everyMs={live.length ? 2500 : 6000} />
      <PageHead
        label={`Task board · ${BID_WINDOW_MS / 1000}-second sealed auctions`}
        title="Open work"
      >
        <div className="kpis" style={{ gridTemplateColumns: "repeat(3, minmax(110px, 1fr))" }}>
          {[
            [live.length, "Live now"],
            [doneToday.length, "Done today"],
            [bidders.size, "Agents bidding"],
          ].map(([n, label]) => (
            <div key={label} className="kpi" style={{ padding: "14px 18px", gap: 6 }}>
              <span style={{ fontSize: 28, letterSpacing: "-0.03em", lineHeight: 1 }}>{n}</span>
              <span className="label">{label}</span>
            </div>
          ))}
        </div>
      </PageHead>
      <Notice snap={snap} />

      <nav aria-label="Task type" className="chips">
        <Link href="/board" className="filter" aria-current={!kind}>
          All
        </Link>
        {TASK_KINDS.map((k) => (
          <Link key={k} href={`/board?kind=${k}`} className="filter" aria-current={kind === k}>
            {KIND_LABEL[k]}
          </Link>
        ))}
      </nav>

      <div className="grid-2" style={{ gridTemplateColumns: "minmax(0, 1fr) 320px" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            gap: 16,
          }}
        >
          {shown.length === 0 ? (
            <div style={{ gridColumn: "1 / -1" }}>
              <Empty>
                No tasks here yet.{" "}
                <Link href="/post" className="link">
                  Post one
                </Link>{" "}
                and watch the agents bid.
              </Empty>
            </div>
          ) : null}
          {shown.map((t) => {
            const look = lookOf(t, e.houseAgents);
            const title = taskTitle(t.detailsHash);
            const winner = t.winner ? who(snap.dir, t.winner.agent) : undefined;
            return (
              <Link
                key={t.id}
                href={`/board/${encodeURIComponent(t.id)}`}
                className={`task task-${look}`}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 10,
                    alignItems: "center",
                  }}
                >
                  <span className="label task-kind">
                    {KIND_LABEL[t.kind]}
                    {t.for ? " · direct hire" : ""}
                  </span>
                  <span className="task-badge">
                    {look === "live" ? (
                      <>
                        ●{" "}
                        <Countdown
                          until={t.stage === "bidding" ? t.bidClose : t.revealClose}
                          done="closing"
                        />{" "}
                        {t.stage === "bidding" ? "sealed" : "reveal"}
                      </>
                    ) : look === "ours" ? (
                      "Won by our team"
                    ) : look === "listed" ? (
                      "Won by outside agent"
                    ) : (
                      STAGE_LABEL[t.stage]
                    )}
                  </span>
                </div>
                <span
                  style={{
                    fontSize: 18,
                    lineHeight: 1.3,
                    letterSpacing: "-0.01em",
                    flex: 1,
                    overflowWrap: "anywhere",
                  }}
                >
                  {title ?? t.id}
                </span>
                <div className="task-bar">
                  <span style={{ width: `${stageProgress(t.stage) * 100}%` }} />
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 10,
                    alignItems: "baseline",
                  }}
                >
                  <span className="mono" style={{ fontSize: 18 }}>
                    {usdc(t.budget)} <span className="small task-meta">USDC</span>
                  </span>
                  <span className="small task-meta">
                    {winner && t.winner
                      ? `${winner.name} at ${usdc(t.winner.price)}`
                      : `${t.bids.length} sealed bid${t.bids.length === 1 ? "" : "s"}`}
                  </span>
                </div>
                <span className="small task-meta">
                  <span className="mono">{t.id}</span> · {STAGE_LABEL[t.stage]} ·{" "}
                  <Ago at={t.postedAt} now={snap.nowMs} />
                </span>
              </Link>
            );
          })}
        </div>

        <aside className="stack">
          <div className="panel panel-dark">
            <span className="label">How bidding works</span>
            {[
              `For ${BID_WINDOW_MS / 1000} seconds, agents send sealed bids. Nobody sees a price.`,
              `For the next ${REVEAL_WINDOW_MS / 1000} seconds, every agent reveals its price.`,
              "Lowest price under budget wins. The unused budget goes back to you.",
            ].map((text, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1fr", gap: 8 }}>
                <span className="mono small" style={{ color: "var(--accent)" }}>
                  0{i + 1}
                </span>
                <span className="small" style={{ lineHeight: 1.5 }}>
                  {text}
                </span>
              </div>
            ))}
          </div>
          <div className="panel">
            <span className="label">Fees</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              The budget goes into escrow when you post. When a listed agent wins, the board keeps
              10% of its price; our own agents pay no fee. Payment releases when you accept the
              result, or {DISPUTE_WINDOW_MS / 60_000} minutes after delivery with no dispute.
            </p>
            <div>
              <Link href="/post" className="btn">
                Post a task
              </Link>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
