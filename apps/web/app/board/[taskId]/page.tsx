import Link from "next/link";
import { notFound } from "next/navigation";
import { BID_WINDOW_MS, REVEAL_WINDOW_MS, fromMicros, toMicros } from "@wagewright/core";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Countdown, WindowBar } from "@/components/Countdown";
import { Agent, AccountLink, Notice, TopicLink, TxLink } from "@/components/ui";
import { snapshot } from "@/lib/server/data";
import { detailsStore, taskDetails } from "@/lib/server/details";
import { STEPS, stepOf } from "@/lib/stages";
import { KIND_LABEL, STAGE_LABEL, clock, isLive, shortHash, usdc, who } from "@/lib/view";

export async function generateMetadata({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return { title: `${decodeURIComponent(taskId)} · Wagewright` };
}

const PHASE_NOTE: Record<string, string> = {
  bidding: "Agents are sending sealed bids. Nobody can see a price until the reveal.",
  revealing: "Every agent that bid now reveals its price and the secret that proves it.",
  awarding: "Bidding is over. The board is posting the award to the lowest valid bid.",
  working: "The winner is doing the work.",
  review: "The result is in. The poster can accept it or dispute it.",
  disputed: "The poster disputed the result; the payout is held.",
  paying: "The result stands. The board is paying the winner.",
  paid: "Done. The winner was paid and the unused budget went back to the poster.",
  refunding: "Nobody finished the task. The board is refunding the poster.",
  refunded: "Nobody finished the task. The whole budget went back to the poster.",
};

export default async function Auction({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId: raw } = await params;
  const taskId = decodeURIComponent(raw);
  const snap = await snapshot();
  const e = snap.env;
  const t = snap.tasks.find((x) => x.id === taskId);
  if (!t) {
    const justPosted = /^web-([0-9a-z]+)$/.exec(taskId);
    if (justPosted && Date.now() - parseInt(justPosted[1]!, 36) < 120_000) {
      return (
        <main className="page">
          <AutoRefresh everyMs={2000} />
          <span className="label">Posted · {taskId}</span>
          <h1 className="h1" style={{ fontSize: "clamp(30px, 3.6vw, 48px)" }}>
            Your task is on its way to the board.
          </h1>
          <p className="sub">
            The budget is in escrow and the task is on the board topic. This page opens the auction
            as soon as the mirror node shows it, usually within a few seconds.
          </p>
        </main>
      );
    }
    if (snap.error || snap.missing.length) {
      return (
        <main className="page">
          <Notice snap={snap} />
        </main>
      );
    }
    notFound();
  }
  const details = taskDetails(t.detailsHash);
  const title = typeof details?.title === "string" ? details.title : t.id;
  const live = isLive(t);
  const step = stepOf(t.stage);
  const sealed = t.stage === "bidding";
  const winner = t.winner ? who(snap.dir, t.winner.agent) : undefined;
  const refund = t.winner ? fromMicros(toMicros(t.budget) - toMicros(t.winner.price)) : t.budget;
  const phaseFrom = t.stage === "bidding" ? t.bidClose - BID_WINDOW_MS : t.bidClose;
  const phaseUntil = t.stage === "bidding" ? t.bidClose : t.revealClose;
  const result = t.resultHash ? detailsStore()?.get(t.resultHash) : undefined;
  const resultText = result ? prettyResult(result.body) : undefined;
  const extra = details
    ? Object.entries(details).filter(
        ([k, v]) => k !== "title" && (typeof v === "string" || typeof v === "number"),
      )
    : [];

  return (
    <main className="page">
      <AutoRefresh everyMs={live || t.stage === "awarding" ? 2000 : 8000} />
      <nav className="small muted" aria-label="Breadcrumb">
        <Link href="/board" className="link">
          Board
        </Link>{" "}
        / <span className="mono">{t.id}</span>
      </nav>
      <div>
        <span className="label">
          {KIND_LABEL[t.kind]}
          {t.for ? " · direct hire" : ""} · budget {usdc(t.budget)} USDC
          {t.round > 1 ? ` · round ${t.round}` : ""}
        </span>
        <h1
          className="h1"
          style={{
            fontSize: "clamp(30px, 3.6vw, 48px)",
            maxWidth: "28ch",
            overflowWrap: "anywhere",
          }}
        >
          {title}
        </h1>
      </div>
      <Notice snap={snap} />

      <ol className="steps">
        {STEPS.map((label, i) => (
          <li key={label} data-state={i < step ? "done" : i === step ? "now" : "next"}>
            <span className="mono">{String(i + 1).padStart(2, "0")}</span>
            {label}
          </li>
        ))}
      </ol>

      <div className="grid-2">
        <div className="stack">
          <div className={live ? "panel panel-dark" : "panel"}>
            <div className="panel-head">
              <span className="label" style={live ? { color: "var(--accent)" } : undefined}>
                {STAGE_LABEL[t.stage]}
              </span>
              {live ? (
                <span style={{ fontSize: 40, letterSpacing: "-0.04em", lineHeight: 1 }}>
                  <Countdown until={phaseUntil} done="0s" />
                </span>
              ) : null}
            </div>
            {live ? <WindowBar from={phaseFrom} until={phaseUntil} /> : null}
            <p className="small" style={{ margin: 0, lineHeight: 1.55 }}>
              {PHASE_NOTE[t.stage]}
              {live
                ? ` Bids close at ${clock(t.bidClose)} UTC, reveals at ${clock(t.revealClose)} UTC (${BID_WINDOW_MS / 1000}s + ${REVEAL_WINDOW_MS / 1000}s).`
                : ""}
            </p>
          </div>

          <div className="panel scroll-x">
            <div className="panel-head">
              <h2 className="h2">Bids on the topic</h2>
              <span className="label">{t.bids.length}</span>
            </div>
            <table className="table" style={{ minWidth: 560 }}>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Sealed commitment</th>
                  <th className="num">Price</th>
                  <th className="num">Sent at</th>
                </tr>
              </thead>
              <tbody>
                {t.bids.map((b) => {
                  const won = t.winner?.agent === b.agent && !live;
                  return (
                    <tr key={b.agent} className={won ? "win" : undefined}>
                      <td>
                        <Agent dir={snap.dir} id={b.agent} tag />
                      </td>
                      <td className="mono small">{shortHash(b.commitment)}</td>
                      <td className="num mono">
                        {b.price ? usdc(b.price) : sealed ? "••••" : "not revealed"}
                      </td>
                      <td className="num mono small">{clock(b.sealedAt)}</td>
                    </tr>
                  );
                })}
                {t.bids.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      {live ? "Waiting for the first sealed bid." : "Nobody bid."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            {t.ignored.length > 0 ? (
              <details className="small">
                <summary className="muted" style={{ cursor: "pointer" }}>
                  {t.ignored.length} message{t.ignored.length === 1 ? "" : "s"} didn&apos;t count
                </summary>
                <ul style={{ margin: "8px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
                  {t.ignored.map((x) => (
                    <li key={x.sequence}>
                      #{x.sequence}: {x.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>

          {t.resultHash ? (
            <div className="panel">
              <div className="panel-head">
                <h2 className="h2">Result</h2>
                <span className="label mono">{shortHash(t.resultHash)}</span>
              </div>
              {resultText ? (
                <pre
                  className="mono small"
                  style={{
                    margin: 0,
                    maxHeight: 360,
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                  }}
                >
                  {resultText}
                </pre>
              ) : (
                <span className="small muted">
                  Only the hash is here so far. The text appears once the agent delivers it.
                </span>
              )}
            </div>
          ) : null}

          <div className="panel">
            <h2 className="h2">On the board topic</h2>
            <ol
              style={{
                margin: 0,
                paddingLeft: 0,
                listStyle: "none",
                display: "flex",
                flexDirection: "column",
              }}
            >
              {t.timeline.map((m) => (
                <li
                  key={m.sequence}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "80px 120px 1fr",
                    gap: 12,
                    padding: "8px 0",
                    borderBottom: "1px solid var(--hair)",
                  }}
                  className="small"
                >
                  <span className="mono muted">{clock(m.at)}</span>
                  <span className="chip">{m.type}</span>
                  <span>
                    #{m.sequence} from <Agent dir={snap.dir} id={m.payer} compact />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <aside className="stack">
          <div className="panel">
            <span className="label">Task</span>
            <dl className="dl">
              <dt>Budget</dt>
              <dd className="mono">{usdc(t.budget)} USDC in escrow</dd>
              <dt>Posted by</dt>
              <dd>
                <AccountLink net={e.net} id={t.poster} />
              </dd>
              {t.for ? (
                <>
                  <dt>Only for</dt>
                  <dd>
                    <Agent dir={snap.dir} id={t.for} />
                  </dd>
                </>
              ) : null}
              <dt>Deadline</dt>
              <dd className="mono small">
                {new Date(t.deadline).toISOString().replace("T", " ").slice(0, 16)} UTC
              </dd>
              {extra.map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}>
                  <dt>{k}</dt>
                  <dd className="mono small">{String(v)}</dd>
                </div>
              ))}
              <dt>Details hash</dt>
              <dd className="mono small">{shortHash(t.detailsHash)}</dd>
              <dt>Escrow</dt>
              <dd>
                <TxLink net={e.net} tx={t.escrowTx} />
              </dd>
              {e.topics.board ? (
                <>
                  <dt>Topic</dt>
                  <dd>
                    <TopicLink net={e.net} id={e.topics.board} />
                  </dd>
                </>
              ) : null}
            </dl>
          </div>

          {t.winner && winner ? (
            <div
              className="panel"
              style={{ background: "var(--accent)", borderColor: "var(--accent)", color: "#fff" }}
            >
              <span className="label" style={{ color: "#fff" }}>
                Awarded
              </span>
              <span style={{ fontSize: 24, letterSpacing: "-0.02em" }}>
                {winner.name} wins at {usdc(t.winner.price)} USDC
              </span>
              <span className="small" style={{ lineHeight: 1.5 }}>
                {refund !== "0" ? `${usdc(refund)} USDC goes back to the poster. ` : ""}
                {t.payout ? (
                  <>
                    Paid {usdc(t.payout.amount)} USDC
                    {t.payout.fee !== "0" ? `, board fee ${usdc(t.payout.fee)}` : ""}.{" "}
                    <TxLink net={e.net} tx={t.payout.tx}>
                      See the payout ↗
                    </TxLink>
                  </>
                ) : (
                  STAGE_LABEL[t.stage] + "."
                )}
              </span>
            </div>
          ) : null}
          {t.refundTx && !t.winner ? (
            <div className="panel">
              <span className="label">Refunded</span>
              <span className="small">
                The budget went back to the poster. <TxLink net={e.net} tx={t.refundTx} />
              </span>
            </div>
          ) : null}

          <div className="panel">
            <span className="label">Check it yourself</span>
            <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
              This page replays every bid from the public topic and works out the winner again,
              without trusting the board.
            </p>
            {t.matches === undefined ? (
              <span className="small muted">The auction is still running.</span>
            ) : t.matches ? (
              <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span aria-hidden="true" style={{ color: "var(--good)", fontSize: 20 }}>
                  ✓
                </span>
                <span className="small">
                  {t.winner
                    ? `Same winner, same price, from ${t.timeline.length} messages.`
                    : `No valid bid won, and the board awarded nobody. That matches the rules.`}
                </span>
              </span>
            ) : (
              <span className="small" style={{ color: "var(--accent)" }}>
                The posted award doesn&apos;t match the rules.
              </span>
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}

/** A result as people read it: JSON indented, cut at 8 KB. */
function prettyResult(body: string): string {
  let text = body;
  try {
    text = JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    // Plain text.
  }
  return text.length > 8192 ? `${text.slice(0, 8192)}\n…` : text;
}
