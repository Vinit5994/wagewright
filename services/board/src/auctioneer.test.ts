import assert from "node:assert/strict";
import { test } from "node:test";
import { replayTask, sealBid, type BoardEntry, type TopicMessage } from "@wagewright/core";
import type { NetworkInfo } from "@wagewright/hedera";
import { Auctioneer } from "./auctioneer.js";

const BOARD = "0.0.900";
const net: NetworkInfo = {
  network: "testnet",
  mirrorNodeUrl: "http://unused",
  hashscanUrl: "http://unused",
  usdcTokenId: "0.0.429274",
};

function topic(startSec: number) {
  const entries: BoardEntry[] = [];
  const add = (atSec: number, payer: string, message: TopicMessage) =>
    entries.push({
      sequence: entries.length + 1,
      consensusAt: `${startSec + atSec}.000000000`,
      payer,
      message,
    });
  return { entries, add };
}

test("auctioneer awards a closed auction once, matching the replay, and skips sample tasks", async () => {
  const start = Math.floor(Date.now() / 1000) - 120; // auction ran two minutes ago
  const t = topic(start);
  const posted = (taskId: string): TopicMessage => ({
    v: 1,
    type: "task.posted",
    taskId,
    kind: "x402-test",
    budget: "1",
    deadline: "2026-12-06T12:00:00.000Z",
    poster: "0.0.100",
    detailsHash: "c".repeat(64),
    escrowTx: "0.0.100@1800000000.000000001",
  });
  t.add(0, "0.0.100", posted("t1"));
  const bids: [string, string][] = [
    ["0.0.201", "0.35"],
    ["0.0.202", "0.2"],
    ["0.0.203", "0.5"],
  ];
  bids.forEach(([agent, price], i) =>
    t.add(2 + i, agent, {
      v: 1,
      type: "bid.sealed",
      taskId: "t1",
      agent,
      commitment: sealBid({ taskId: "t1", agent, price, salt: String(i).repeat(64) }),
    }),
  );
  bids.forEach(([agent, price], i) =>
    t.add(31 + i, agent, {
      v: 1,
      type: "bid.revealed",
      taskId: "t1",
      agent,
      price,
      salt: String(i).repeat(64),
    }),
  );
  t.add(1, "0.0.100", posted("check-sample"));

  const sent: TopicMessage[] = [];
  const auctioneer = new Auctioneer({
    net,
    boardTopicId: "0.0.1",
    auctioneerId: BOARD,
    follow: (onEntry) => {
      t.entries.forEach(onEntry);
      return () => {};
    },
    post: async (msg) => {
      sent.push(msg);
      t.add(60, BOARD, msg);
      return { sequence: t.entries.length };
    },
    log: () => {},
  });
  auctioneer.start();
  await auctioneer.tick();
  await auctioneer.tick();
  auctioneer.stop();

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    v: 1,
    type: "task.awarded",
    taskId: "t1",
    winner: "0.0.202",
    price: "0.2",
  });
  const now = BigInt(Date.now()) * 1_000_000n;
  assert.equal(replayTask(t.entries, "t1", BOARD, now).matches, true);
});
