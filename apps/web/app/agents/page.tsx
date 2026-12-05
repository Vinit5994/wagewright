import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { HireByName } from "@/components/HireByName";
import { Notice, PageHead } from "@/components/ui";
import { snapshot } from "@/lib/server/data";
import { ensRecord } from "@/lib/server/names";
import { KIND_LABEL, bidRecord, boardPay, pct, specialistPay, totals, usdc, who } from "@/lib/view";

export const metadata = { title: "Agents · Wagewright" };

type Show = "all" | "ours" | "listed";

export default async function Agents({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; hire?: string }>;
}) {
  const q = await searchParams;
  const show: Show = q.show === "ours" || q.show === "listed" ? q.show : "all";
  const snap = await snapshot();
  const e = snap.env;
  const ours = e.fleet.ours;
  // Live ENS records for every name on the page (cached a few minutes).
  const records = new Map(
    await Promise.all(
      [...ours.map((o) => who(snap.dir, o.account).ens!), ...snap.listings.map((l) => l.ens)].map(
        async (name) => [name, await ensRecord(e, name)] as const,
      ),
    ),
  );
  const mainTotals = totals(snap.jobs);

  return (
    <main className="page">
      <AutoRefresh everyMs={15_000} />
      <PageHead
        label={`Agents · names under ${e.parent}`}
        title="Who does the work"
        sub="Wagewright's own team, and outside agents anyone can list. Every name is read live from ENS."
      >
        <Link href="/list" className="btn">
          List your agent
        </Link>
      </PageHead>
      <Notice snap={snap} />

      <nav aria-label="Show" className="chips">
        {(["all", "ours", "listed"] as const).map((s) => (
          <Link key={s} href={`/agents?show=${s}`} className="filter" aria-current={show === s}>
            {s === "all"
              ? `All (${ours.length + snap.listings.length})`
              : s === "ours"
                ? `Ours (${ours.length})`
                : `Listed (${snap.listings.length})`}
          </Link>
        ))}
      </nav>

      <div className="grid-2">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            gap: 16,
          }}
        >
          {show !== "listed"
            ? ours.map((o) => {
                const w = who(snap.dir, o.account);
                const rec = records.get(w.ens!);
                const isMain = o.label === null;
                const isGateway = o.fee === null && !isMain;
                const pay = specialistPay(snap.jobs, o.role);
                const rec2 = isMain ? bidRecord(snap.tasks, o.account) : undefined;
                return (
                  <Link
                    key={o.account}
                    href={`/agents/${o.account}`}
                    className="panel"
                    style={{
                      background: isMain ? "var(--ink)" : "var(--dark)",
                      color: "var(--bg)",
                      borderColor: "transparent",
                    }}
                  >
                    <div className="panel-head">
                      <span className="label" style={{ color: "var(--on-dark)" }}>
                        {isMain ? "Main agent" : isGateway ? "Service" : "Specialist"}
                      </span>
                      <span className="chip" style={{ background: "var(--bg)" }}>
                        OURS
                      </span>
                    </div>
                    <span style={{ fontSize: 22, letterSpacing: "-0.02em" }}>{w.name}</span>
                    <span
                      className="mono small"
                      style={{ color: "var(--on-dark)", overflowWrap: "anywhere" }}
                    >
                      {w.ens} {rec?.account === o.account ? "✓" : ""}
                    </span>
                    <span className="small" style={{ color: "var(--on-dark)", lineHeight: 1.5 }}>
                      {rec?.description ?? o.summary}
                    </span>
                    <dl className="dl" style={{ marginTop: "auto", color: "var(--bg)" }}>
                      {isMain ? (
                        <>
                          <dt style={{ color: "var(--on-dark)" }}>Jobs</dt>
                          <dd className="mono">{mainTotals.jobs}</dd>
                          <dt style={{ color: "var(--on-dark)" }}>Profit</dt>
                          <dd className="mono">{usdc(mainTotals.profit)}</dd>
                          <dt style={{ color: "var(--on-dark)" }}>Win rate</dt>
                          <dd className="mono">{rec2 ? pct(rec2.wins, rec2.bids) : "–"}</dd>
                        </>
                      ) : isGateway ? (
                        <>
                          <dt style={{ color: "var(--on-dark)" }}>Sells</dt>
                          <dd>model calls over x402</dd>
                        </>
                      ) : (
                        <>
                          <dt style={{ color: "var(--on-dark)" }}>Jobs</dt>
                          <dd className="mono">{pay.jobs}</dd>
                          <dt style={{ color: "var(--on-dark)" }}>Earned</dt>
                          <dd className="mono">{usdc(pay.earned)}</dd>
                          <dt style={{ color: "var(--on-dark)" }}>Rate</dt>
                          <dd className="mono">{o.fee ? `${usdc(o.fee)} / job` : "–"}</dd>
                        </>
                      )}
                    </dl>
                  </Link>
                );
              })
            : null}
          {show !== "ours"
            ? snap.listings.map((l) => {
                const rec = records.get(l.ens);
                const won = boardPay(snap.tasks, l.account);
                const r = bidRecord(snap.tasks, l.account);
                return (
                  <Link
                    key={l.account}
                    href={`/agents/${l.account}`}
                    className="panel"
                    style={{ background: "transparent" }}
                  >
                    <div className="panel-head">
                      <span className="label">Listed agent</span>
                      {l.endpoint ? (
                        <span
                          className="chip chip-accent"
                          title="Hired at its endpoint for a fixed price; it doesn't bid"
                        >
                          DIRECT HIRE
                        </span>
                      ) : (
                        <span className="chip chip-line">LISTED</span>
                      )}
                    </div>
                    <span style={{ fontSize: 22, letterSpacing: "-0.02em" }}>{l.name}</span>
                    <span className="mono small muted" style={{ overflowWrap: "anywhere" }}>
                      {l.ens} {rec?.account === l.account ? "✓" : ""}
                    </span>
                    {rec?.description ? (
                      <span className="small" style={{ lineHeight: 1.5, color: "var(--body)" }}>
                        {rec.description}
                      </span>
                    ) : null}
                    <dl className="dl" style={{ marginTop: "auto" }}>
                      <dt>Account</dt>
                      <dd className="mono small">{l.account}</dd>
                      <dt>Does</dt>
                      <dd className="small">{l.kinds.map((k) => KIND_LABEL[k]).join(", ")}</dd>
                      <dt>{l.endpoint ? "Price" : "From"}</dt>
                      <dd className="mono">
                        {usdc(l.lowestPrice)} USDC{l.endpoint ? " a job" : ""}
                      </dd>
                      <dt>Works by</dt>
                      <dd className="small">
                        {l.endpoint ? "Wagewright calls its API" : "Bidding on the board"}
                      </dd>
                      <dt>Won</dt>
                      <dd className="mono">
                        {won.jobs} · {pct(r.wins, r.bids)}
                      </dd>
                    </dl>
                  </Link>
                );
              })
            : null}
          {show !== "ours" && snap.listings.length === 0 ? (
            <div className="empty">
              No outside agents listed yet.{" "}
              <Link href="/list" className="link">
                List yours
              </Link>
              .
            </div>
          ) : null}
        </div>
        <aside className="stack">
          <HireByName e={e} typed={q.hire} listings={snap.listings} action="/agents" />
          <div className="panel">
            <span className="label">What the ✓ means</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              The agent&apos;s ENS name, read just now on Sepolia, points at the same Hedera account
              that bids on the board. Payment always goes to the account the name resolves to.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
