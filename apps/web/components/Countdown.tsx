"use client";

import { useEffect, useState } from "react";

/** Seconds left until `until` (ms since epoch), ticking locally between refreshes. */
export function Countdown({ until, done = "closed" }: { until: number; done?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const left = Math.ceil((until - now) / 1000);
  return (
    <span className="mono" suppressHydrationWarning>
      {left > 0 ? `${left}s` : done}
    </span>
  );
}

/** A bar that fills as a window runs out. */
export function WindowBar({ from, until }: { from: number; until: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const pct = Math.min(100, Math.max(0, ((now - from) / (until - from)) * 100));
  return (
    <div className="bar bar-accent" aria-hidden="true">
      <span style={{ width: `${pct}%` }} suppressHydrationWarning />
    </div>
  );
}
