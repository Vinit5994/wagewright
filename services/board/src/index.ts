import {
  BID_WINDOW_MS,
  FLEET,
  REVEAL_WINDOW_MS,
  loadConfig,
  requireConfig,
} from "@wagewright/core";
import { hashscan, makeClient, networkInfo, signer } from "@wagewright/hedera";
import { Board } from "./board.js";
import { hederaTreasury } from "./treasury.js";

// Board service: runs the 30 s sealed auctions on the board topic, holds each
// task's budget in escrow, and pays out, reassigns or refunds by the rules.

const cfg = loadConfig();
const c = requireConfig(cfg, "BOARD_TOPIC_ID", "ESCROW_ID", "ESCROW_KEY", "BOARD_FEE_ID");
const net = networkInfo(cfg);
const escrow = signer(c.ESCROW_ID, c.ESCROW_KEY);
const client = makeClient(net.network, escrow);

const houseAgents = new Set(
  FLEET.map((m) => cfg[`${m.envPrefix}_ID`]).filter((id): id is string => !!id),
);

const board = new Board({
  net,
  boardTopicId: c.BOARD_TOPIC_ID,
  auctioneerId: c.ESCROW_ID,
  boardFeeId: c.BOARD_FEE_ID,
  houseAgents,
  treasury: hederaTreasury({ net, client, escrow, tokenId: cfg.USDC_TOKEN_ID }),
  client,
  log: (line) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`),
});

console.log(`Board service on ${net.network}`);
console.log(`  board topic ${hashscan.topic(net, c.BOARD_TOPIC_ID)}`);
console.log(`  escrow and awards ${hashscan.account(net, c.ESCROW_ID)}`);
console.log(
  `  board fee to ${c.BOARD_FEE_ID}, 10% on listed agents, none on our ${houseAgents.size}`,
);
console.log(
  `  ${BID_WINDOW_MS / 1000} s of sealed bids, ${REVEAL_WINDOW_MS / 1000} s of reveals, lowest price wins\n`,
);
board.start();

const stop = () => {
  board.stop();
  client.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
