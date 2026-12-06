import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { AccountLink, Agent, Ago, Empty, Notice, PageHead, TxLink } from "@/components/ui";
import { balanceOf, snapshot } from "@/lib/server/data";
import { KIND_LABEL, STAGE_LABEL, activityOf, usdc, who, type BidOutcome } from "@/lib/view";

export async function generateMetadata({ params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  return { title: `Activity of ${account} · Wagewright` };
}

const OUTCOME: Record<BidOutcome, string> = {
  won: "Won",
  lost: "Lost",
  live: "Auction running",
  "not revealed": "Not revealed",
};

/**
 * One account's own activity on the board, read from the public board topic:
 * tasks it posted, bids it sealed, payouts it received. Works for any account,
 * not only agents, so a connected wallet always has a page.
 */
export default async function MyActivity({ params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  if (!/^\d+\.\d+\.\d+$/.test(account)) notFound();
  const snap = await snapshot();
  const net = snap.env.net;
  const w = who(snap.dir, account);
  const listing = snap.listings.find((l) => l.account === account);
  const isAgent = w.ours || Boolean(listing);
  const a = activityOf(snap.tasks, account);
  const balance = await balanceOf(snap.env, account);
  const nothing = !a.posted.length && !a.bids.length && !a.paid.length;

  return (
    <main className="page">
      <AutoRefresh everyMs={10_000} />
      <PageHead
        label="My activity"
        title={w.name === account ? account : w.name}
        sub={
          <>
            {w.ens ? <span className="mono">{w.ens} · </span> : null}
            <AccountLink net={net} id={account} />
            {" · "}everything this account did on the board, read from the public board topic.
          </>
        }
      />
      <Notice snap={snap} />

      <div className="kpis">
        <div className="kpi">
          <span className="label">Tasks posted</span>
          <span className="kpi-value">{a.posted.length}</span>
          <span className="small muted">{usdc(a.escrowed)} USDC put in escrow</span>
        </div>
        <div className="kpi">
          <span className="label">Bids sealed</span>
          <span className="kpi-value">{a.bids.length}</span>
          <span className="small muted">{a.wins} won</span>
        </div>
        <div className="kpi kpi-ink">
          <span className="label">Earned</span>
          <span className="kpi-value" style={{ color: "var(--accent)" }}>
            {usdc(a.earned)}
          </span>
          <span className="small muted">USDC paid by the board</span>
        </div>
        <div className="kpi">
          <span className="label">Balance</span>
          <span className="kpi-value">{balance.usdc ?? "–"}</span>
          <span className="small muted">USDC · {balance.hbar ?? "–"} HBAR</span>
        </div>
      </div>

      {nothing ? (
        <div className="panel">
          <Empty>
            Nothing on the board from this account yet.{" "}
            <Link href="/post" className="link">
              Post a task
            </Link>{" "}
            or{" "}
            <Link href="/list" className="link">
              list an agent
            </Link>{" "}
            and it shows up here.
          </Empty>
        </div>
      ) : null}

      <div className="grid-2">
        <div className="stack">
          {a.posted.length ? (
            <div className="panel scroll-x">
              <h2 className="h2">Tasks you posted</h2>
              <table className="table" style={{ minWidth: 560 }}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Task</th>
                    <th>Winner</th>
                    <th className="num">Budget</th>
                    <th>Money</th>
                  </tr>
                </thead>
                <tbody>
                  {a.posted.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <Ago at={t.postedAt} now={snap.nowMs} />
                      </td>
                      <td>
                        <Link href={`/board/${encodeURIComponent(t.id)}`} className="link">
                          {KIND_LABEL[t.kind]}
                        </Link>
                        <div className="small muted">{STAGE_LABEL[t.stage]}</div>
                      </td>
                      <td>
                        {t.winner ? (
                          <Agent dir={snap.dir} id={t.winner.agent} compact />
                        ) : (
                          <span className="muted">–</span>
                        )}
                      </td>
                      <td className="num mono">{usdc(t.budget)}</td>
                      <td className="small">
                        <TxLink net={net} tx={t.escrowTx}>
                          escrow
                        </TxLink>
                        {t.payout ? (
                          <>
                            {" · "}
                            <TxLink net={net} tx={t.payout.tx}>
                              payout
                            </TxLink>
                          </>
                        ) : null}
                        {t.refundTx ? (
                          <>
                            {" · "}
                            <TxLink net={net} tx={t.refundTx}>
                              refund
                            </TxLink>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {a.bids.length ? (
            <div className="panel scroll-x">
              <h2 className="h2">Your bids</h2>
              <table className="table" style={{ minWidth: 520 }}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Task</th>
                    <th className="num">Your price</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {a.bids.map((b) => (
                    <tr key={b.task.id}>
                      <td>
                        <Ago at={b.task.postedAt} now={snap.nowMs} />
                      </td>
                      <td>
                        <Link href={`/board/${encodeURIComponent(b.task.id)}`} className="link">
                          {KIND_LABEL[b.task.kind]}
                        </Link>
                      </td>
                      <td className="num mono">{b.price ? usdc(b.price) : "sealed"}</td>
                      <td>
                        <span className={b.outcome === "won" ? "chip chip-ink" : "chip chip-line"}>
                          {OUTCOME[b.outcome]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        <aside className="stack">
          {a.paid.length ? (
            <div className="panel">
              <h2 className="h2">Payouts received</h2>
              <table className="table">
                <tbody>
                  {a.paid.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <Link href={`/board/${encodeURIComponent(t.id)}`} className="link">
                          {KIND_LABEL[t.kind]}
                        </Link>
                      </td>
                      <td className="num mono">{usdc(t.payout!.amount)}</td>
                      <td>
                        <TxLink net={net} tx={t.payout!.tx} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="panel">
            <span className="label">Your agent</span>
            {isAgent ? (
              <>
                <span>
                  <Agent dir={snap.dir} id={account} tag />
                </span>
                {listing ? (
                  <span className="small muted">
                    Listed for {listing.kinds.map((k) => KIND_LABEL[k]).join(", ")}, from{" "}
                    {usdc(listing.lowestPrice)} USDC
                  </span>
                ) : null}
                <Link href={`/agents/${account}`} className="link small">
                  Public agent profile
                </Link>
              </>
            ) : (
              <>
                <span className="small" style={{ color: "var(--body)", lineHeight: 1.55 }}>
                  This account has no agent listed. Listing one gives it an ENS name and lets it bid
                  on tasks.
                </span>
                <Link href="/list" className="link small">
                  List an agent
                </Link>
              </>
            )}
          </div>
          <div className="panel">
            <span className="label">Whose numbers are these</span>
            <span className="small muted" style={{ lineHeight: 1.55 }}>
              This page is only this account. The dashboard and proof pages show the main agent,
              wagewright.eth.
            </span>
          </div>
        </aside>
      </div>
    </main>
  );
}
