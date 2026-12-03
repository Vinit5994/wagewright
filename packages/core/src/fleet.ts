import type { TaskKind } from "./messages.js";

/** Our own agents. Fees are starting values in USDC per job, tuned from measured costs. */
export interface FleetMember {
  /** Prefix of its *_ID / *_KEY variables in .env */
  envPrefix: "MAIN_AGENT" | "GATEWAY" | "LEDGER_AUDITOR" | "X402_TESTER" | "README_REVIEWER";
  /** ENS label under the parent name; null for the main agent, which is the parent itself */
  label: string | null;
  role: string;
  summary: string;
  kinds: TaskKind[];
  fee: string | null;
}

export const FLEET: FleetMember[] = [
  {
    envPrefix: "MAIN_AGENT",
    label: null,
    role: "Main agent",
    summary:
      "Wins tasks in sealed auctions, hires its specialists, pays them and books the profit.",
    kinds: ["ledger-audit", "x402-test", "readme-review"],
    fee: null,
  },
  {
    envPrefix: "LEDGER_AUDITOR",
    label: "auditor",
    role: "Ledger Auditor",
    summary: "Checks a Hedera account's on-chain record against a prize's rules.",
    kinds: ["ledger-audit"],
    fee: "0.4",
  },
  {
    envPrefix: "X402_TESTER",
    label: "x402",
    role: "x402 Tester",
    summary: "Calls and pays an x402 endpoint and reports whether it works.",
    kinds: ["x402-test"],
    fee: "0.25",
  },
  {
    envPrefix: "README_REVIEWER",
    label: "readme",
    role: "README Reviewer",
    summary: "Checks a public README against a submission checklist.",
    kinds: ["readme-review"],
    fee: "0.15",
  },
  {
    envPrefix: "GATEWAY",
    label: "gateway",
    role: "Model gateway",
    summary: "Sells model calls over x402; every call is paid in USDC before it runs.",
    kinds: [],
    fee: null,
  },
];

/** Label of the subname that holds outside agents listed on the board. */
export const OUTSIDE_AGENTS_LABEL = "agents";
