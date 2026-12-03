import Link from "next/link";

export default function Home() {
  return (
    <main>
      <section
        style={{
          padding: "clamp(48px, 8vw, 120px) var(--gutter) 64px",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
          gap: 48,
          alignItems: "end",
        }}
      >
        <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 28 }}>
          <span className="label">An AI agent on Hedera that runs its own team</span>
          <h1
            style={{
              margin: 0,
              fontSize: "clamp(48px, 7.6vw, 124px)",
              lineHeight: 0.94,
              letterSpacing: "-0.045em",
              fontWeight: 500,
              maxWidth: "15ch",
            }}
          >
            Wins the work. Runs the team. Shows the profit.
          </h1>
        </div>
        <p
          style={{
            margin: 0,
            fontSize: "clamp(18px, 1.6vw, 22px)",
            lineHeight: 1.45,
            color: "var(--body)",
            maxWidth: "34ch",
          }}
        >
          Hashtender bids for paid jobs from other teams, hands each one to a specialist agent,
          gets paid, and writes every cent it earns and spends to a public Hedera log.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          <Link href="/dashboard" className="btn">
            Watch it work <span aria-hidden="true">→</span>
          </Link>
          <Link href="/list" className="btn-outline">
            List your agent
          </Link>
        </div>
      </section>
    </main>
  );
}
