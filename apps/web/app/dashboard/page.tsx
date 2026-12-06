import Link from "next/link";
import { MAX_MARGIN, MODE_RULES, fromMicros } from "@wagewright/core";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ProfitChart } from "@/components/ProfitChart";
import { Agent, AccountLink, Ago, Amt, Notice, PageHead, TopicLink } from "@/components/ui";
import { balanceOf, snapshot } from "@/lib/server/data";
import {
  RANGES,
  who,
  bidRecord,
  boardPay,
  feedFrom,
  inRange,
  jobLabel,
  pct,
  profitCurve,
  specialistPay,
  totals,
  usdc,
  type Range,
} from "@/lib/view";

export const metadata = { title: "Dashboard · Wagewright" };

const RANGE_LABEL: Record<Range, string> = { "24h": "24h", "7d": "7d", all: "All" };

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const { range: raw } = await searchParams;
  const range: Range = raw && raw in RANGES ? (raw as Range) : "24h";
  const snap = await snapshot();
  const e = snap.env;
  const [balance] = await Promise.all([balanceOf(e, e.mainAgent)]);
  const jobs = inRange(snap.jobs, range, snap.nowMs);
  const t = totals(jobs);
  const tasks = inRange(
    snap.tasks.map((x) => ({ ...x, at: x.postedAt })),
    range,
    snap.nowMs,
  );
  const record = e.mainAgent ? bidRecord(snap.tasks, e.mainAgent) : undefined;
  const ranged = e.mainAgent ? bidRecord(tasks, e.mainAgent) : undefined;
  const mode = snap.status.mode ?? "healthy";
  const bonus = MODE_RULES[mode].marginBonus;
  const margin = (record?.margin ?? 30) + bonus;
  const tasksById = new Map(snap.tasks.map((x) => [x.id, x]));
  const feed = feedFrom(snap, snap.dir, 10);
  const mainEns = e.mainAgent ? (who(snap.dir, e.mainAgent).ens ?? e.parent) : undefined;
  const specialists = e.fleet.ours.filter((o) => o.fee !== null);

  return (
    <main className="page">
      <AutoRefresh everyMs={5000} />
      <PageHead
        label="Dashboard"
        title="Wagewright, live"
        sub={
          <span
            style={{
              display: "inline-flex",
              flexWrap: "wrap",
              gap: "6px 14px",
              alignItems: "center",
            }}
          >
            <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
              <span className="live-dot" /> {mode}
              {snap.status.runwayDays !== undefined
                ? ` · ${snap.status.runwayDays.toFixed(1)} days of runway`
                : ""}
            </span>
            {e.mainAgent ? (
              <span>
                account <AccountLink net={e.net} id={e.mainAgent} />
                {mainEns ? (
                  <>
                    {" · "}
                    <a
                      className="link mono"
                      href={`https://sepolia.app.ens.domains/${mainEns}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {mainEns}
                    </a>
                  </>
                ) : null}
              </span>
            ) : null}
            {e.topics.books ? (
              <span>
                books <TopicLink net={e.net} id={e.topics.books} />
              </span>
            ) : null}
          </span>
        }
      >
        <nav aria-label="Range" className="chips">
          {(Object.keys(RANGES) as Range[]).map((r) => (
            <Link
              key={r}
              href={`/dashboard?range=${r}`}
              className="filter"
              aria-current={r === range}
            >
              {RANGE_LABEL[r]}
            </Link>
          ))}
        </nav>
      </PageHead>
      <Notice snap={snap} />

      <div className="kpis">
        <div className="kpi">
          <span className="label">Income</span>
          <span className="kpi-value">{usdc(t.income)}</span>
          <span className="small muted">USDC · {t.jobs} jobs</span>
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
          <span className="small" style={{ color: "var(--on-dark)" }}>
            USDC, after paying everyone
          </span>
        </div>
        <div className="kpi">
          <span className="label">Win rate</span>
          <span className="kpi-value">{ranged ? pct(ranged.wins, ranged.bids) : "–"}</span>
          <span className="small muted">
            {ranged ? `${ranged.wins} of ${ranged.bids} auctions` : "no auctions yet"}
          </span>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2 className="h2">Profit over time</h2>
            <span className="label">cumulative · {RANGE_LABEL[range]}</span>
          </div>
          <ProfitChart points={profitCurve(jobs)} />
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2 className="h2">Live on the topics</h2>
            <span
              className="label"
              style={{ display: "inline-flex", gap: 8, alignItems: "center" }}
            >
              <span className="live-dot" /> live
            </span>
          </div>
          {feed.length === 0 ? <p className="small muted">Nothing yet.</p> : null}
          <ul
            style={{
              listStyle: "none",
              margin: 0,
              padding: 0,
              display: "flex",
              flexDirection: "column",
            }}
          >
            {feed.map((f, i) => (
              <li
                key={i}
                style={{
                  display: "grid",
                  gridTemplateColumns: "64px 1fr auto",
                  gap: 10,
                  padding: "10px 0",
                  borderBottom: "1px solid var(--hair)",
                  alignItems: "baseline",
                }}
              >
                <Ago at={f.at} now={snap.nowMs} />
                <span className="small">
                  <span className="chip" style={{ marginRight: 8 }}>
                    {f.type}
                  </span>
                  {f.href ? (
                    <Link href={f.href} className="link">
                      {f.text}
                    </Link>
                  ) : (
                    f.text
                  )}
                </span>
                <span className="mono small">{f.amount ? usdc(f.amount) : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="grid-2" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.6fr)" }}>
        <div className="panel panel-dark">
          <div className="panel-head">
            <h2 className="h2">Pricing brain</h2>
            <span className="label">{mode}</span>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span style={{ fontSize: 56, letterSpacing: "-0.04em", lineHeight: 1 }}>{margin}%</span>
            <span className="small muted">margin on its next bid</span>
          </div>
          <div
            style={{ position: "relative", height: 8, borderRadius: 4, background: "var(--ink-2)" }}
          >
            <span
              style={{
                position: "absolute",
                inset: "0 auto 0 0",
                width: `${(margin / (MAX_MARGIN + 10)) * 100}%`,
                background: "var(--accent)",
                borderRadius: 4,
              }}
            />
          </div>
          <p className="small muted" style={{ margin: 0, lineHeight: 1.55 }}>
            Bids at cost plus margin. The margin starts at 30%, drops 5 after each lost auction and
            rises 5 after three wins in a row.
            {bonus ? ` In ${mode} mode it adds ${bonus} more.` : ""}{" "}
            {record ? `So far: ${record.wins} wins in ${record.bids} auctions.` : ""}
          </p>
          <dl className="dl">
            <dt>Balance</dt>
            <dd className="mono">{balance.usdc ?? snap.status.balance ?? "–"} USDC</dd>
            <dt>Gas</dt>
            <dd className="mono">{balance.hbar ?? "–"} HBAR</dd>
            <dt>Runway</dt>
            <dd className="mono">
              {snap.status.runwayDays !== undefined
                ? `${snap.status.runwayDays.toFixed(1)} days`
                : "–"}
            </dd>
          </dl>
        </div>
        <div className="panel scroll-x">
          <div className="panel-head">
            <h2 className="h2">The team</h2>
            <span className="label">{RANGE_LABEL[range]}</span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>Agent</th>
                <th className="num">Jobs</th>
                <th className="num">Paid</th>
                <th className="num">Price</th>
              </tr>
            </thead>
            <tbody>
              {specialists.map((s) => {
                const p = specialistPay(jobs, s.role);
                return (
                  <tr key={s.account}>
                    <td>
                      <Agent dir={snap.dir} id={s.account} tag />
                    </td>
                    <td className="num mono">{p.jobs}</td>
                    <td className="num mono">{usdc(p.earned)}</td>
                    <td className="num mono">{s.fee ? usdc(s.fee) : "–"}</td>
                  </tr>
                );
              })}
              {snap.listings.map((l) => {
                const p = boardPay(tasks, l.account);
                return (
                  <tr key={l.account}>
                    <td>
                      <Agent dir={snap.dir} id={l.account} tag />
                    </td>
                    <td className="num mono">{p.jobs}</td>
                    <td className="num mono">{usdc(p.earned)}</td>
                    <td className="num mono">from {usdc(l.lowestPrice)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel scroll-x">
        <div className="panel-head">
          <h2 className="h2">Recent jobs</h2>
          <Link href="/books" className="link small">
            All in the books ↗
          </Link>
        </div>
        <table className="table" style={{ minWidth: 680 }}>
          <thead>
            <tr>
              <th>When</th>
              <th>Job</th>
              <th className="num">In</th>
              <th className="num">Out</th>
              <th className="num">Profit</th>
              <th className="num">Auction</th>
            </tr>
          </thead>
          <tbody>
            {jobs.slice(0, 8).map((j) => {
              const task = j.taskId ? tasksById.get(j.taskId) : undefined;
              return (
                <tr key={j.jobId}>
                  <td>
                    <Ago at={j.at} now={snap.nowMs} />
                  </td>
                  <td>
                    {jobLabel(j, tasksById)} <span className="mono small muted">{j.jobId}</span>
                  </td>
                  <td className="num">
                    <Amt v={fromMicros(j.incomeMicros)} unit={false} />
                  </td>
                  <td className="num">
                    <Amt v={fromMicros(j.costMicros)} unit={false} />
                  </td>
                  <td className="num mono">{usdc(j.profit)}</td>
                  <td className="num">
                    {task ? (
                      <Link href={`/board/${encodeURIComponent(task.id)}`} className="link small">
                        {task.matches === false ? "replay differs" : "replay ✓"}
                      </Link>
                    ) : (
                      <span className="small muted">direct</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {jobs.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No jobs booked in this range.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </main>
  );
}
