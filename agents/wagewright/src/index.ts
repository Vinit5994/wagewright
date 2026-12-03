import { loadConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";

// Wagewright, the main agent.
// Watches, prices, bids, hands off, collects and books its profit. Built in M6.

const cfg = loadConfig();
const net = networkInfo(cfg);
const account = cfg.MAIN_AGENT_ID;

console.log("Wagewright, the main agent");
console.log(`network: ${net.network}`);
console.log(
  account
    ? `account: ${account} (${hashscan.account(net, account)})`
    : "account: not set yet (run the M2 setup script)",
);
