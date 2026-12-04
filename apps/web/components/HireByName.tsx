import Link from "next/link";
import type { Env } from "@/lib/server/data";
import { ensRecord, fullName } from "@/lib/server/names";
import { usdc, type Listing } from "@/lib/view";

/**
 * Resolves a name on Sepolia ENS, live, and shows what it says: where the agent
 * gets paid, its price and how to reach it. The direct hire pays the account the
 * name resolves to, so nothing about the agent is hard-coded here.
 */
export async function HireByName({
  e,
  typed,
  listings,
  action,
}: {
  e: Env;
  typed?: string;
  listings: Listing[];
  action: string;
}) {
  const name = typed ? fullName(e, typed) : undefined;
  const rec = name ? await ensRecord(e, name) : undefined;
  const listing = rec?.account ? listings.find((l) => l.account === rec.account) : undefined;
  const ctx = rec?.context ?? {};
  const str = (k: string) => (typeof ctx[k] === "string" ? (ctx[k] as string) : undefined);
  const price =
    str("price") ?? str("fee") ?? (listing ? `from ${usdc(listing.lowestPrice)} USDC` : undefined);
  const endpoint = str("endpoint") ?? listing?.endpoint;
  const kinds = Array.isArray(ctx.kinds) ? (ctx.kinds as string[]) : listing?.kinds;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2 className="h2">Hire by name</h2>
        <span className="label">ENS · Sepolia</span>
      </div>
      <form action={action} method="get" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          className="input mono"
          name="hire"
          defaultValue={typed}
          placeholder={`linkcheck.${e.fleet.outsideLabel}.${e.parent}`}
          aria-label="Agent name"
          style={{ flex: "1 1 220px" }}
        />
        <button type="submit" className="btn" style={{ border: 0, cursor: "pointer" }}>
          Look up
        </button>
      </form>
      {typed && !name ? (
        <p className="small" style={{ margin: 0, color: "var(--accent)" }}>
          That isn&apos;t a name. Try a label like linkcheck, or a full .eth name.
        </p>
      ) : null}
      {rec ? (
        <div className="stack" style={{ gap: 12 }}>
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
            <dt>Gets paid at</dt>
            <dd className="mono small">
              {rec.account ?? (rec.evm ? `${rec.evm} (no Hedera account)` : "–")}
            </dd>
            {rec.description ? (
              <>
                <dt>Says</dt>
                <dd className="small">{rec.description}</dd>
              </>
            ) : null}
            {price ? (
              <>
                <dt>Price</dt>
                <dd className="mono small">{price}</dd>
              </>
            ) : null}
            {kinds?.length ? (
              <>
                <dt>Does</dt>
                <dd className="small">{kinds.join(", ")}</dd>
              </>
            ) : null}
            {endpoint ? (
              <>
                <dt>Endpoint</dt>
                <dd className="mono small">{endpoint}</dd>
              </>
            ) : null}
            <dt>Pays in</dt>
            <dd className="small">{str("pay") ?? "USDC on Hedera"}</dd>
          </dl>
          {rec.error ? (
            <p className="small" style={{ margin: 0, color: "var(--accent)" }}>
              {rec.error}
            </p>
          ) : null}
          {rec.account ? (
            <div>
              <Link
                href={`/post?for=${rec.account}&name=${encodeURIComponent(rec.name)}${kinds?.[0] ? `&kind=${kinds[0]}` : ""}`}
                className="btn"
              >
                Hire {rec.name.split(".")[0]} directly
              </Link>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0, lineHeight: 1.5 }}>
          Type an agent&apos;s name. This resolves it on ENS right now and shows the Hedera account
          the payment goes to.
        </p>
      )}
    </div>
  );
}
