import Link from "next/link";
import { fromMicros } from "@wagewright/core";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Ago, Notice, PageHead, TopicLink, TxLink } from "@/components/ui";
import { snapshot } from "@/lib/server/data";
import { taskTitle } from "@/lib/server/details";
import { SOURCE_LABEL, jobLabel, replayAll, totals, usdc } from "@/lib/view";

export const metadata = { title: "The books · Wagewright" };

export default async function Books() {
  const snap = await snapshot();
  const e = snap.env;
  const t = totals(snap.jobs);
  const tasksById = new Map(snap.tasks.map((x) => [x.id, x]));
  const replay = replayAll(snap.tasks);
  const differ = snap.tasks.filter((x) => x.matches === false);
  const mirror = e.topics.books
    ? `${e.net.mirrorNodeUrl}/api/v1/topics/${e.topics.books}/messages`
    : undefined;

  return (
    <main className="page">
      <AutoRefresh everyMs={10_000} />
      <PageHead
        label={e.topics.books ? `Open books · topic ${e.topics.books}` : "Open books"}
        title="The books"
        sub="Every job is booked on Hedera with what came in, what went out and the transaction behind each line."
      />
      <Notice snap={snap} />

      <div className="kpis">
        <div className="kpi">
          <span className="label">Income</span>
          <span className="kpi-value">{usdc(t.income)}</span>
        </div>
        <div className="kpi">
          <span className="label">Costs</span>
          <span className="kpi-value">{usdc(t.costs)}</span>
          <span className="small muted">
            {usdc(t.internal)} own team · {usdc(t.external)} outside
          </span>
        </div>
        <div className="kpi kpi-ink">
          <span className="label">Profit</span>
          <span className="kpi-value" style={{ color: "var(--accent)" }}>
            {usdc(t.profit)}
          </span>
        </div>
        <div className="kpi">
          <span className="label">Jobs booked</span>
          <span className="kpi-value">{t.jobs}</span>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2 className="h2">Every job</h2>
            <span className="label">newest first · USDC</span>
          </div>
          {snap.jobs.length === 0 ? <p className="small muted">Nothing booked yet.</p> : null}
          <div style={{ display: "flex", flexDirection: "column" }}>
            {snap.jobs.map((j, i) => {
              const task = j.taskId ? tasksById.get(j.taskId) : undefined;
              const title = task ? taskTitle(task.detailsHash) : undefined;
              return (
                <details key={j.jobId} open={i === 0} className="job">
                  <summary>
                    <span style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                      <span>
                        {jobLabel(j, tasksById)}
                        {title ? <span className="muted"> · {title}</span> : null}
                      </span>
                      <span className="mono small muted">
                        {j.jobId} · {SOURCE_LABEL[j.source]} · <Ago at={j.at} now={snap.nowMs} />
                      </span>
                    </span>
                    <span className="mono small muted num">in {fromMicros(j.incomeMicros)}</span>
                    <span className="mono small muted num">out {fromMicros(j.costMicros)}</span>
                    <span
                      className="mono num"
                      style={{ color: j.profit.startsWith("-") ? "var(--accent)" : undefined }}
                    >
                      {usdc(j.profit.startsWith("-") ? j.profit : `+${j.profit}`)}
                    </span>
                  </summary>
                  <table className="table" style={{ margin: "4px 0 16px" }}>
                    <tbody>
                      {[
                        ...j.income.map((l) => ({ ...l, sign: "+" })),
                        ...j.costs.map((l) => ({ ...l, sign: "−" })),
                      ].map((l, k) => (
                        <tr key={k}>
                          <td>
                            {l.what}{" "}
                            <span className={l.kind === "external" ? "chip chip-line" : "chip"}>
                              {l.kind}
                            </span>
                          </td>
                          <td className="num mono">
                            {l.sign}
                            {usdc(l.amount)}
                          </td>
                          <td className="num">
                            <TxLink net={e.net} tx={l.tx} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {task ? (
                    <p className="small" style={{ margin: "0 0 16px" }}>
                      <Link href={`/board/${encodeURIComponent(task.id)}`} className="link">
                        See the auction for {task.id} ↗
                      </Link>
                    </p>
                  ) : null}
                </details>
              );
            })}
          </div>
        </div>

        <aside className="stack">
          <div className="panel">
            <span className="label">Check it yourself</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              Anyone can read the books straight from a Hedera mirror node. No account needed.
            </p>
            {mirror ? (
              <a
                href={mirror}
                target="_blank"
                rel="noreferrer"
                className="pre"
                style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
              >
                GET /api/v1/topics/{e.topics.books}/messages
              </a>
            ) : null}
            {e.topics.books ? (
              <span className="small">
                On HashScan: <TopicLink net={e.net} id={e.topics.books} />
              </span>
            ) : null}
          </div>
          <div className="panel panel-dark">
            <span className="label">Replay every auction</span>
            <p className="small muted" style={{ margin: 0, lineHeight: 1.55 }}>
              This page re-runs each sealed auction from the bids on the board topic, with the same
              rules the board uses, and compares the winner with the award the board posted.
            </p>
            <span style={{ fontSize: 40, letterSpacing: "-0.04em", lineHeight: 1 }}>
              {replay.matching} of {replay.decided}
            </span>
            <span className="small muted">
              {replay.decided === 0
                ? "No decided auctions yet."
                : differ.length === 0
                  ? "winners match the rules."
                  : "winners match. These don't:"}
            </span>
            {differ.map((x) => (
              <Link key={x.id} href={`/board/${encodeURIComponent(x.id)}`} className="link small">
                {x.id}
              </Link>
            ))}
          </div>
        </aside>
      </div>
    </main>
  );
}
