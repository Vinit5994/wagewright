import { loadConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";

// Board service: auctioneer, escrow and board API.
// Runs 30 s sealed auctions, holds budgets in escrow and pays out. Built in M4 and M5.

const cfg = loadConfig();
const net = networkInfo(cfg);
const account = cfg.ESCROW_ID;

console.log("Board service: auctioneer, escrow and board API");
console.log(`network: ${net.network}`);
console.log(
  account
    ? `account: ${account} (${hashscan.account(net, account)})`
    : "account: not set yet (run the M2 setup script)",
);
