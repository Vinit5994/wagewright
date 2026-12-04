import type { TaskKind } from "@wagewright/core";
import { ledgerAuditor } from "./ledger-auditor.js";
import { readmeReviewer } from "./readme-reviewer.js";
import { x402Tester } from "./x402-tester.js";
import type { Specialist } from "./types.js";

export * from "./types.js";
export { readmeReviewer } from "./readme-reviewer.js";
export { ledgerAuditor } from "./ledger-auditor.js";
export { x402Tester, MAX_X402_PRICE } from "./x402-tester.js";
export { safeFetch, refuseUrl } from "./safe-fetch.js";

/** Our specialists, by the kind of job each does. */
export const SPECIALISTS: Partial<Record<TaskKind, Specialist>> = {
  "ledger-audit": ledgerAuditor,
  "x402-test": x402Tester,
  "readme-review": readmeReviewer,
};
