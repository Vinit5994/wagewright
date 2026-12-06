"use server";

import { env } from "@/lib/server/data";
import { detailsStore } from "@/lib/server/details";
import { parsePost } from "@/lib/post";
import { encodeMessage, toMicros } from "@wagewright/core";

const GAP_MS = 20_000;

// ---------- Posting from the visitor's own wallet ----------

export interface WalletPost {
  error?: string;
  taskId?: string;
  detailsHash?: string;
  deadline?: string;
  budget?: string;
  /** The budget in USDC's smallest unit, for the wallet's transfer. */
  micros?: string;
  escrow?: string;
  usdc?: string;
  topic?: string;
  memo?: string;
  for?: string;
  kind?: string;
}

const ACCOUNT_ID = /^\d+\.\d+\.\d+$/;
const lastByAccount = new Map<string, number>();

/**
 * Checks the form for a post the visitor's wallet pays for, keeps the details off
 * chain and says what the wallet must send: the budget to escrow, then task.posted.
 */
export async function prepareWalletPost(
  form: Record<string, string>,
  account: string,
): Promise<WalletPost> {
  const e = env();
  const c = e.cfg;
  if (c.HEDERA_NETWORK !== "testnet")
    return { error: "Posting from this page only runs on testnet." };
  if (!c.ESCROW_ID || !c.BOARD_TOPIC_ID)
    return { error: "This app can't post yet: .env needs ESCROW_ID and BOARD_TOPIC_ID." };
  if (!ACCOUNT_ID.test(account)) return { error: "Connect a Hedera wallet first." };
  if (account === c.ESCROW_ID) return { error: "The escrow account can't post tasks." };
  const input = parsePost(form);
  if ("error" in input) return input;
  if (Date.now() - (lastByAccount.get(account) ?? 0) < GAP_MS)
    return { error: "One post every 20 seconds, please. Try again in a moment." };
  lastByAccount.set(account, Date.now());
  const store = detailsStore();
  if (!store) return { error: "Couldn't open the details store (data/details.db)." };
  const taskId = `web-${Date.now().toString(36)}`;
  const detailsHash = store.put("task", { title: input.title, ...input.details });
  return {
    taskId,
    detailsHash,
    deadline: new Date(Date.now() + input.minutes * 60_000).toISOString(),
    budget: input.budget,
    micros: toMicros(input.budget).toString(),
    escrow: c.ESCROW_ID,
    usdc: c.USDC_TOKEN_ID,
    topic: c.BOARD_TOPIC_ID,
    memo: `Wagewright escrow ${taskId}`,
    kind: input.kind,
    ...(input.for ? { for: input.for } : {}),
  };
}

/** The exact task.posted text the wallet sends, once its escrow transfer has gone through. */
export async function walletPostedMessage(p: {
  taskId: string;
  kind: string;
  budget: string;
  deadline: string;
  poster: string;
  detailsHash: string;
  escrowTx: string;
  for?: string;
}): Promise<{ message?: string; error?: string }> {
  try {
    const message = encodeMessage({
      v: 1,
      type: "task.posted",
      taskId: p.taskId,
      kind: p.kind as never,
      budget: p.budget,
      deadline: p.deadline,
      poster: p.poster,
      detailsHash: p.detailsHash,
      escrowTx: p.escrowTx,
      ...(p.for ? { for: p.for } : {}),
    });
    return { message };
  } catch (err) {
    return { error: err instanceof Error ? err.message.split("\n")[0] : String(err) };
  }
}
