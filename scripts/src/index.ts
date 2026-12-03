import { loadConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";

// Setup and demo scripts.
// Creates accounts and topics on testnet. Built in M2.

const cfg = loadConfig();
const net = networkInfo(cfg);
const account = cfg.HEDERA_OPERATOR_ID;

console.log("Setup and demo scripts");
console.log(`network: ${net.network}`);
console.log(
  account
    ? `account: ${account} (${hashscan.account(net, account)})`
    : "account: not set yet (run the M2 setup script)",
);
