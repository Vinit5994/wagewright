import { loadConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";

// Specialists: Ledger Auditor, x402 Tester, README Reviewer.
// Each does one kind of job for a fixed fee. Built in M7.

const cfg = loadConfig();
const net = networkInfo(cfg);
const account = cfg.LEDGER_AUDITOR_ID;

console.log("Specialists: Ledger Auditor, x402 Tester, README Reviewer");
console.log(`network: ${net.network}`);
console.log(
  account
    ? `account: ${account} (${hashscan.account(net, account)})`
    : "account: not set yet (run the M2 setup script)",
);
