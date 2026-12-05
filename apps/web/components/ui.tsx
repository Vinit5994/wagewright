import Link from "next/link";
import { hashscan, type NetworkInfo } from "@wagewright/hedera";
import type { Snapshot } from "@/lib/server/data";
import { usdc, who, type Directory } from "@/lib/view";

export function PageHead(props: {
  label: string;
  title: string;
  sub?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <span className="label">{props.label}</span>
        <h1 className="h1">{props.title}</h1>
        {props.sub ? <p className="sub">{props.sub}</p> : null}
      </div>
      {props.children ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

/** Says when the data couldn't be read, so an empty page never looks like "no activity". */
export function Notice({ snap }: { snap: Snapshot }) {
  if (snap.missing.length > 0) {
    return (
      <p className="notice">
        This app reads its accounts and topics from the repo&apos;s .env, which is missing{" "}
        <span className="mono">{snap.missing.join(", ")}</span>. Run{" "}
        <span className="mono">pnpm setup:hedera</span> first.
      </p>
    );
  }
  if (snap.error) {
    return (
      <p className="notice">
        Couldn&apos;t read the Hedera mirror node just now ({snap.error}). Showing what was read
        before; the page tries again on its own.
      </p>
    );
  }
  return null;
}

export function Amt({ v, unit = true }: { v: string; unit?: boolean }) {
  return (
    <span className="mono">
      {usdc(v)}
      {unit ? <span className="muted"> USDC</span> : null}
    </span>
  );
}

export function TxLink({
  net,
  tx,
  children,
}: {
  net: NetworkInfo;
  tx: string;
  children?: React.ReactNode;
}) {
  return (
    <a className="link mono" href={hashscan.transaction(net, tx)} target="_blank" rel="noreferrer">
      {children ?? "HashScan ↗"}
    </a>
  );
}

export function AccountLink({ net, id }: { net: NetworkInfo; id: string }) {
  return (
    <a className="link mono" href={hashscan.account(net, id)} target="_blank" rel="noreferrer">
      {id}
    </a>
  );
}

export function TopicLink({ net, id }: { net: NetworkInfo; id: string }) {
  return (
    <a className="link mono" href={hashscan.topic(net, id)} target="_blank" rel="noreferrer">
      {id}
    </a>
  );
}

/** An account by name, with its ENS name under it and a tag for ours or listed. */
export function Agent({
  dir,
  id,
  tag = false,
  compact = false,
}: {
  dir: Directory;
  id: string;
  tag?: boolean;
  compact?: boolean;
}) {
  const w = who(dir, id);
  const isAgent = w.ours || !!w.ens;
  const name = isAgent ? (
    <Link href={`/agents/${w.account}`} className="link">
      {w.name}
    </Link>
  ) : (
    <span>{w.name}</span>
  );
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
      <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {name}
        {tag && isAgent ? (
          <span className={w.ours ? "chip chip-ink" : "chip chip-outside"}>
            {w.ours ? "WAGEWRIGHT TEAM" : "OUTSIDE AGENT"}
          </span>
        ) : null}
      </span>
      {!compact && w.ens ? <span className="mono small muted">{w.ens}</span> : null}
      {!compact && !w.ens && w.name !== w.account ? (
        <span className="mono small muted">{w.account}</span>
      ) : null}
    </span>
  );
}

export function Ago({ at, now }: { at: number; now: number }) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  const text =
    s < 60
      ? `${s}s ago`
      : s < 3600
        ? `${Math.floor(s / 60)}m ago`
        : s < 86400
          ? `${Math.floor(s / 3600)}h ago`
          : `${Math.floor(s / 86400)}d ago`;
  return (
    <time
      className="mono small muted"
      dateTime={new Date(at).toISOString()}
      title={new Date(at).toISOString()}
    >
      {text}
    </time>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}
