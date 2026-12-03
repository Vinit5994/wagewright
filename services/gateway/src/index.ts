import { loadConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";

// Model gateway: x402 in front of the model API.
// Charges USDC per model call before it runs. Built in M3.

const cfg = loadConfig();
const net = networkInfo(cfg);
const account = cfg.GATEWAY_ID;

console.log("Model gateway: x402 in front of the model API");
console.log(`network: ${net.network}`);
console.log(
  account
    ? `account: ${account} (${hashscan.account(net, account)})`
    : "account: not set yet (run the M2 setup script)",
);
