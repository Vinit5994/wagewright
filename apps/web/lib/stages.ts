import type { Stage } from "./view";

/** The six steps of a task, as the auction page shows them. */
export const STEPS = ["Posted", "Sealed", "Reveal", "Awarded", "Work", "Paid"] as const;

/** Index of the step a task is on (steps before it are done). */
export function stepOf(stage: Stage): number {
  switch (stage) {
    case "bidding":
      return 1;
    case "revealing":
    case "awarding":
      return 2;
    case "working":
    case "review":
    case "disputed":
      return 4;
    case "paying":
      return 5;
    case "paid":
      return 6;
    case "refunding":
    case "refunded":
      return 3;
  }
}

export function stageProgress(stage: Stage): number {
  return Math.min(1, stepOf(stage) / STEPS.length);
}
