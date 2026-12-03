export function ComingSoon({ title, milestone }: { title: string; milestone: string }) {
  return (
    <main style={{ padding: "clamp(48px, 8vw, 120px) var(--gutter)" }}>
      <span className="label">{milestone}</span>
      <h1
        style={{
          margin: "16px 0 0",
          fontSize: "clamp(40px, 5vw, 72px)",
          lineHeight: 1,
          letterSpacing: "-0.04em",
          fontWeight: 500,
        }}
      >
        {title}
      </h1>
      <p style={{ color: "var(--muted)", fontSize: 18, maxWidth: "40ch" }}>
        This page is being built.
      </p>
    </main>
  );
}
