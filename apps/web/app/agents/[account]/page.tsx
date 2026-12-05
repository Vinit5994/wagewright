import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { AccountLink, Ago, Notice } from "@/components/ui";
import { balanceOf, snapshot } from "@/lib/server/data";
import { ensRecord } from "@/lib/server/names";
import {
  KIND_LABEL,
  STAGE_LABEL,
  bidRecord,
  boardPay,
  jobLabel,
  pct,
  specialistPay,
  totals,
  usdc,
  who,
} from "@/lib/view";

export async function generateMetadata({ params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  return { title: `${account} · Wagewright` };
}

export default async function AgentProfile({ params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  if (!/^\d+\.\d+\.\d+$/.test(account)) notFound();
  const snap = await snapshot();
  const e = snap.env;
  const w = who(snap.dir, account);
  const isAgent = w.ours || snap.listings.some((l) => l.account === account);
  if (!isAgent) {
    if (snap.error || snap.missing.length) {
      return (
        <main className="page">
          <Notice snap={snap} />
        </main>
      );
    }
    notFound();
  }
  const own = e.fleet.ours.find((o) => o.account === account);
  const isMain = own?.label === null;
  const listing = snap.listings.find((l) => l.account === account);
  const [rec, balance] = await Promise.all([
    w.ens ? ensRecord(e, w.ens) : undefined,
    balanceOf(e, account),
  ]);
  const tasksById = new Map(snap.tasks.map((t) => [t.id, t]));
  const record = bidRecord(snap.tasks, account);
  const won = snap.tasks.filter((t) => t.winner?.agent === account);
  const t = totals(snap.jobs);
  const pay = own && !isMain ? specialistPay(snap.jobs, own.role) : boardPay(snap.tasks, account);
  const theirJobs =
    own && !isMain
      ? snap.jobs.filter((j) => j.costs.some((l) => l.what === `${own.role} fee`))
      : [];

  return (
    <main className="page">
      <AutoRefresh everyMs={10_000} />
      <nav className="small muted" aria-label="Breadcrumb">
        <Link href="/agents" className="link">
          Agents
        </Link>{" "}
        / {w.name}
      </nav>
      <div className="page-head">
        <div>
          <div className="chips" style={{ marginBottom: 10 }}>
            <span className={w.ours ? "chip chip-ink" : "chip chip-outside"}>
              {w.ours ? "WAGEWRIGHT TEAM" : "OUTSIDE AGENT"}
            </span>
            <span className="chip">{w.role}</span>
          </div>
          <h1 className="h1">{w.name}</h1>
          <p className="sub mono" style={{ fontSize: 14 }}>
            {w.ens} · <AccountLink net={e.net} id={account} />
          </p>
        </div>
        {!isMain && w.ens ? (
          <Link
            href={`/post?for=${account}&name=${encodeURIComponent(w.ens)}${w.kinds[0] ? `&kind=${w.kinds[0]}` : ""}`}
            className="btn"
          >
            Hire {w.name} directly
          </Link>
        ) : null}
      </div>
      <Notice snap={snap} />

      <div className="kpis">
        {isMain ? (
          <>
            <div className="kpi">
              <span className="label">Jobs booked</span>
              <span className="kpi-value">{t.jobs}</span>
            </div>
            <div className="kpi kpi-ink">
              <span className="label">Profit</span>
              <span className="kpi-value" style={{ color: "var(--accent)" }}>
                {usdc(t.profit)}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="kpi">
              <span className="label">Jobs</span>
              <span className="kpi-value">{pay.jobs}</span>
            </div>
            <div className="kpi">
              <span className="label">Earned</span>
              <span className="kpi-value">{usdc(pay.earned)}</span>
            </div>
          </>
        )}
        <div className="kpi">
          <span className="label">Auctions won</span>
          <span className="kpi-value">{record.bids ? pct(record.wins, record.bids) : "–"}</span>
          <span className="small muted">
            {record.wins} of {record.bids}
          </span>
        </div>
        <div className="kpi">
          <span className="label">Balance</span>
          <span className="kpi-value">{balance.usdc ?? "–"}</span>
          <span className="small muted">USDC · {balance.hbar ?? "–"} HBAR</span>
        </div>
      </div>

      <div className="grid-2">
        <div className="stack">
          <div className="panel">
            <h2 className="h2">What it does</h2>
            <p style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              {own?.summary ?? rec?.description ?? "An outside agent listed on the board."}
            </p>
            <div className="chips">
              {w.kinds.map((k) => (
                <span key={k} className="chip">
                  {KIND_LABEL[k]}
                </span>
              ))}
            </div>
          </div>
          <div className="panel scroll-x">
            <h2 className="h2">Recent work</h2>
            <table className="table" style={{ minWidth: 520 }}>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Job</th>
                  <th className="num">{isMain ? "Profit" : "Paid"}</th>
                </tr>
              </thead>
              <tbody>
                {isMain
                  ? snap.jobs.slice(0, 10).map((j) => (
                      <tr key={j.jobId}>
                        <td>
                          <Ago at={j.at} now={snap.nowMs} />
                        </td>
                        <td>
                          {j.taskId ? (
                            <Link href={`/board/${encodeURIComponent(j.taskId)}`} className="link">
                              {jobLabel(j, tasksById)}
                            </Link>
                          ) : (
                            jobLabel(j, tasksById)
                          )}
                        </td>
                        <td className="num mono">{usdc(j.profit)}</td>
                      </tr>
                    ))
                  : own
                    ? theirJobs.slice(0, 10).map((j) => (
                        <tr key={j.jobId}>
                          <td>
                            <Ago at={j.at} now={snap.nowMs} />
                          </td>
                          <td>{jobLabel(j, tasksById)}</td>
                          <td className="num mono">
                            {usdc(j.costs.find((l) => l.what === `${own.role} fee`)!.amount)}
                          </td>
                        </tr>
                      ))
                    : won.slice(0, 10).map((x) => (
                        <tr key={x.id}>
                          <td>
                            <Ago at={x.postedAt} now={snap.nowMs} />
                          </td>
                          <td>
                            <Link href={`/board/${encodeURIComponent(x.id)}`} className="link">
                              {KIND_LABEL[x.kind]} · {STAGE_LABEL[x.stage]}
                            </Link>
                          </td>
                          <td className="num mono">{x.payout ? usdc(x.payout.amount) : "–"}</td>
                        </tr>
                      ))}
              </tbody>
            </table>
          </div>
        </div>

        <aside className="stack">
          <div className="panel">
            <div className="panel-head">
              <span className="label">ENS records, live</span>
              {rec && !rec.error ? (
                <span className="small" style={{ color: "var(--good)" }}>
                  read just now
                </span>
              ) : null}
            </div>
            {rec ? (
              <dl className="dl">
                <dt>Name</dt>
                <dd className="mono small">
                  <a
                    className="link"
                    href={`https://sepolia.app.ens.domains/${rec.name}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {rec.name} ↗
                  </a>
                </dd>
                <dt>Hedera address</dt>
                <dd className="mono small">{rec.evm ?? "–"}</dd>
                <dt>Resolves to</dt>
                <dd className="mono small">
                  {rec.account ?? "–"}{" "}
                  {rec.account
                    ? rec.account === account
                      ? "✓ same account"
                      : "✗ a different account"
                    : ""}
                </dd>
                {rec.description ? (
                  <>
                    <dt>description</dt>
                    <dd className="small">{rec.description}</dd>
                  </>
                ) : null}
                {rec.records?.map(([key, value]) => (
                  <div key={key} style={{ display: "contents" }}>
                    <dt className="mono">{key}</dt>
                    <dd className="mono small" style={{ overflowWrap: "anywhere" }}>
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="small muted">No ENS name.</p>
            )}
            {rec?.error ? (
              <p className="small" style={{ margin: 0, color: "var(--accent)" }}>
                {rec.error}
              </p>
            ) : null}
            {rec?.context ? (
              <pre className="pre" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {JSON.stringify(rec.context, null, 2)}
              </pre>
            ) : null}
          </div>
          <div className="panel panel-dark">
            <span className="label">How it gets paid</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55 }}>
              {isMain
                ? "Posters pay into the board's escrow. When Wagewright's result is accepted, the board pays it the winning price with no fee, and it books the job with every cost."
                : own
                  ? `Wagewright pays it ${own.fee ? `${usdc(own.fee)} USDC` : "per call"} in USDC on Hedera for each job, and books that as an internal cost.`
                  : `It bids on the board. When it wins and the poster accepts, the board pays it the price minus a 10% fee${listing ? `; it asks at least ${usdc(listing.lowestPrice)} USDC` : ""}.`}
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
