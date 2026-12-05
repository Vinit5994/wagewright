import Link from "next/link";
import { loadConfig } from "@wagewright/core";
import { ConnectButton } from "./wallet/ConnectButton";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/board", label: "Board" },
  { href: "/agents", label: "Agents" },
  { href: "/books", label: "Books" },
];

export function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <rect x="1" y="1" width="20" height="20" rx="5" fill="var(--ink)" />
      <rect x="12" y="5" width="5" height="5" rx="1" fill="var(--accent)" />
    </svg>
  );
}

export function Header() {
  let network = "testnet";
  try {
    network = loadConfig().HEDERA_NETWORK;
  } catch {
    // Bad .env: the pages say so; the header still renders.
  }
  return (
    <header
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        padding: "18px var(--gutter)",
        borderBottom: "1px solid var(--line)",
      }}
    >
      <Link
        href="/"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          fontWeight: 600,
          fontSize: 17,
          letterSpacing: "-0.01em",
        }}
      >
        <Logo />
        Wagewright
      </Link>
      <nav aria-label="Main" style={{ display: "flex", flexWrap: "wrap", gap: 28 }}>
        {NAV.map((item) => (
          <Link key={item.href} href={item.href} className="nav-link">
            {item.label}
          </Link>
        ))}
      </nav>
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <span className="label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="live-dot" />
          {network === "mainnet" ? "Mainnet" : "Testnet"}
        </span>
        <ConnectButton />
        <Link href="/post" className="btn">
          Post a task
        </Link>
      </div>
    </header>
  );
}
