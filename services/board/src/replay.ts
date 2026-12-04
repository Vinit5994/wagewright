import { loadConfig, replayTask, postedTaskIds, requireConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";
import { caughtUpNs, isSampleTask, readAll } from "./topic.js";

// Recomputes every award from the board topic alone and checks it against the
// auctioneer's posted award:  pnpm replay [taskId]

const cfg = loadConfig();
const c = requireConfig(cfg, "BOARD_TOPIC_ID", "ESCROW_ID");
const net = networkInfo(cfg);
const only = process.argv[2];

const entries = await readAll(net, c.BOARD_TOPIC_ID);
const ids = only ? [only] : postedTaskIds(entries).filter((id) => !isSampleTask(id));
const now = caughtUpNs(8000);
let mismatches = 0;

console.log(`Board ${hashscan.topic(net, c.BOARD_TOPIC_ID)}: ${entries.length} messages`);
for (const id of ids) {
  const check = replayTask(entries, id, c.ESCROW_ID, now);
  const o = check.outcome;
  if (!o) {
    console.log(`\n${id}: no valid task.posted`);
    continue;
  }
  console.log(`\n${id}  budget ${o.budget}  round ${o.round}  ${o.status}`);
  o.ranking.forEach((r, i) => console.log(`  ${i + 1}. ${r.agent}  ${r.price} USDC`));
  for (const i of o.ignored) console.log(`  ignored #${i.sequence}: ${i.reason}`);
  if (o.status === "bidding" || o.status === "revealing") continue;
  const award = check.award ? `${check.award.winner} at ${check.award.price}` : "none";
  console.log(`  posted award: ${award}  ->  ${check.matches ? "MATCH" : "MISMATCH"}`);
  if (!check.matches) mismatches += 1;
}
console.log(`\n${ids.length} task(s), ${mismatches} mismatch(es)`);
process.exit(mismatches > 0 ? 1 : 0);
