import { loadConfig, requireConfig } from "@wagewright/core";
import { hashscan, makeClient, networkInfo, signer } from "@wagewright/hedera";
import { Auctioneer } from "./auctioneer.js";

// Board service: runs the 30 s sealed auctions on the board topic.
// Escrow, refunds and payouts come in M5.

const cfg = loadConfig();
const c = requireConfig(cfg, "BOARD_TOPIC_ID", "ESCROW_ID", "ESCROW_KEY");
const net = networkInfo(cfg);
const client = makeClient(net.network, signer(c.ESCROW_ID, c.ESCROW_KEY));

const auctioneer = new Auctioneer({
  net,
  boardTopicId: c.BOARD_TOPIC_ID,
  auctioneerId: c.ESCROW_ID,
  client,
  log: (line) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`),
});

console.log(`Board service on ${net.network}`);
console.log(`  board topic ${hashscan.topic(net, c.BOARD_TOPIC_ID)}`);
console.log(`  awards sent by ${c.ESCROW_ID}`);
console.log("  30 s of sealed bids, 10 s of reveals, lowest price wins\n");
auctioneer.start();

const stop = () => {
  auctioneer.stop();
  client.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
