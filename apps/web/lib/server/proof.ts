import { buildProof } from "../proof";
import { replayAll } from "../view";
import { balanceOf, snapshot } from "./data";

/** The proof summary, read live from the topics and the mirror node. */
export async function liveProof() {
  const snap = await snapshot();
  const e = snap.env;
  const balance = await balanceOf(e, e.mainAgent);
  return buildProof({
    nowMs: snap.nowMs,
    net: e.net,
    mainAgent: e.mainAgent,
    ensName: e.parent,
    gateway: e.cfg.GATEWAY_ID,
    topics: e.topics,
    jobs: snap.jobs,
    books: snap.books,
    status: snap.status,
    balance,
    auctions: replayAll(snap.tasks),
  });
}
