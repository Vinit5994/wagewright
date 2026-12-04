import type { TaskKind } from "@wagewright/core";
import { readmeReviewer } from "./readme-reviewer.js";
import type { Specialist } from "./types.js";

export * from "./types.js";
export { readmeReviewer } from "./readme-reviewer.js";
export { safeFetch, refuseUrl } from "./safe-fetch.js";

/** Our specialists, by the kind of job each does. */
export const SPECIALISTS: Partial<Record<TaskKind, Specialist>> = {
  "readme-review": readmeReviewer,
};
