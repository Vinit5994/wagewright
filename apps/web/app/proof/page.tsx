import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Notice, PageHead } from "@/components/ui";
import { snapshot } from "@/lib/server/data";
import { liveProof } from "@/lib/server/proof";
import { usdc } from "@/lib/view";

export const metadata = {
  title: "Proof · Wagewright",
  description:
    "Wagewright's income, costs and profit from its public Hedera books topic, with a HashScan link behind every line.",
};

function Out({ href, children }: { href: string | null; children: React.ReactNode }) {
  return href ? (
    <a className="link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span className="muted">not set</span>
  );
}

export default async function Proof() {
  const [snap, p] = await Promise.all([snapshot(), liveProof()]);
  const t = p.totals;
  const e = p.earnsAndSpends;

  const rows: { need: string; ok: boolean; evidence: React.ReactNode }[] = [
    {
      need: "Its own Hedera account",
      ok: Boolean(p.agent.account),
      evidence: (
        <>
          <Out href={p.agent.hashscan}>{p.agent.account}</Out> · {p.agent.ens}
        </>
      ),
    },
    {
      need: "Received a payment for work",
      ok: e.paymentsReceivedForWork > 0,
      evidence: e.firstIncome ? (
        <>
          {e.paymentsReceivedForWork} so far, first:{" "}
          <Out href={e.firstIncome.hashscan}>
            {e.firstIncome.what} {usdc(e.firstIncome.amount)} ({e.firstIncome.kind})
          </Out>
        </>
      ) : (
        "none booked yet"
      ),
    },
    {
      need: "Paid for its own inputs",
      ok: e.inputsPaidFor > 0,
      evidence: e.firstCost ? (
        <>
          {e.inputsPaidFor} so far, first:{" "}
          <Out href={e.firstCost.hashscan}>
            {e.firstCost.what} {usdc(e.firstCost.amount)} ({e.firstCost.kind})
          </Out>
        </>
      ) : (
        "none booked yet"
      ),
    },
    {
      need: "Revenue and cost ledger on HashScan",
      ok: Boolean(p.ledger.topic),
      evidence: (
        <>
          <Out href={p.ledger.hashscan}>books topic {p.ledger.topic}</Out> · {t.jobsBooked} jobs
          booked
        </>
      ),
    },
    {
      need: "Revenue from others, kept apart from our own",
      ok: Number(t.incomeExternal) > 0,
      evidence: (
        <>
          {usdc(t.incomeExternal)} external · {usdc(t.incomeInternal)} internal (our own accounts)
        </>
      ),
    },
  ];

  return (
    <main className="page">
      <AutoRefresh everyMs={15_000} />
      <PageHead
        label={`Proof · Hedera ${p.network}`}
        title="Check the books yourself"
        sub="Every number here comes from the main agent's public books topic, and every line links to its Hedera transaction."
      />
      <Notice snap={snap} />

      <div className="kpis">
        <div className="kpi">
          <span className="label">Income</span>
          <span className="kpi-value">{usdc(t.income)}</span>
          <span className="small muted">
            {usdc(t.incomeExternal)} external · {usdc(t.incomeInternal)} internal
          </span>
        </div>
        <div className="kpi">
          <span className="label">Costs</span>
          <span className="kpi-value">{usdc(t.costs)}</span>
          <span className="small muted">
            {usdc(t.costsExternal)} external · {usdc(t.costsInternal)} internal
          </span>
        </div>
        <div className="kpi kpi-ink">
          <span className="label">Profit</span>
          <span className="kpi-value" style={{ color: "var(--accent)" }}>
            {usdc(t.profit)}
          </span>
          <span className="small muted">
            {usdc(t.profitCountingOnlyExternalIncome)} counting only external income
          </span>
        </div>
        <div className="kpi">
          <span className="label">Jobs booked</span>
          <span className="kpi-value">{t.jobsBooked}</span>
          <span className="small muted">
            {p.auctions.replayedWinnerMatches} of {p.auctions.decided} auctions replay to the same
            winner
          </span>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2 className="h2">What the prize asks, checked live</h2>
          </div>
          <table className="table">
            <tbody>
              {rows.map((r) => (
                <tr key={r.need}>
                  <td style={{ width: 28 }}>{r.ok ? "✓" : "–"}</td>
                  <td>{r.need}</td>
                  <td className="small">{r.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ lineHeight: 1.55 }}>
            {p.howToRead}
          </p>
        </div>

        <aside className="stack">
          <div className="panel">
            <span className="label">For agents</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              The same summary as JSON, and a plain-text guide to this site.
            </p>
            <a className="pre" href="/api/proof">
              GET /api/proof
            </a>
            <a className="pre" href="/llms.txt">
              GET /llms.txt
            </a>
          </div>
          <div className="panel">
            <span className="label">Read the topics directly</span>
            {p.ledger.mirrorNode ? (
              <span className="small">
                <Out href={p.ledger.mirrorNode}>Books topic on the mirror node</Out>
              </span>
            ) : null}
            <span className="small">
              <Out href={p.topics.board}>Board topic on HashScan</Out>
            </span>
            <span className="small">
              <Out href={p.topics.registry}>Registry topic on HashScan</Out>
            </span>
            <span className="small">
              <Link href="/books" className="link">
                Every booked job
              </Link>
            </span>
          </div>
        </aside>
      </div>
    </main>
  );
}
