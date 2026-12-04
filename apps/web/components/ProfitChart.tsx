import { fromMicros } from "@wagewright/core";

/** Cumulative profit over time as a step line, drawn on the server. */
export function ProfitChart({
  points,
  height = 220,
}: {
  points: { at: number; micros: bigint }[];
  height?: number;
}) {
  const W = 760;
  const H = height;
  const pad = { l: 8, r: 64, t: 16, b: 24 };
  if (points.length === 0) {
    return (
      <div className="empty" style={{ height }}>
        No booked jobs yet. The line starts with the first one.
      </div>
    );
  }
  const xs = points.map((p) => p.at);
  const ys = points.map((p) => Number(p.micros));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs, x0 + 1);
  const yMin = Math.min(0, ...ys);
  const yMax = Math.max(1, ...ys);
  const x = (t: number) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b);
  let d = `M ${x(xs[0]!)} ${y(0)}`;
  points.forEach((p, i) => {
    d += ` L ${x(p.at)} ${y(i === 0 ? 0 : ys[i - 1]!)} L ${x(p.at)} ${y(ys[i]!)}`;
  });
  const last = points.at(-1)!;
  const area = `${d} L ${x(last.at)} ${y(0)} Z`;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto" }}
      role="img"
      aria-label={`Cumulative profit, now ${fromMicros(last.micros)} USDC`}
    >
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--line)" />
      <path d={area} fill="var(--accent)" opacity="0.08" />
      <path d={d} fill="none" stroke="var(--ink)" strokeWidth="2" />
      <circle cx={x(last.at)} cy={y(ys.at(-1)!)} r="4" fill="var(--accent)" />
      <text
        x={W - pad.r + 8}
        y={y(ys.at(-1)!) + 4}
        fontSize="12"
        fill="var(--ink)"
        fontFamily="var(--font-geist-mono)"
      >
        {fromMicros(last.micros)}
      </text>
      <text
        x={W - pad.r + 8}
        y={y(0) + 4}
        fontSize="11"
        fill="var(--muted)"
        fontFamily="var(--font-geist-mono)"
      >
        0
      </text>
    </svg>
  );
}
