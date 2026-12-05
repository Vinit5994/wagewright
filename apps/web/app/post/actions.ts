"use server";

import { redirect } from "next/navigation";
import { makeClient, publish, signer, transferUsdc } from "@wagewright/hedera";
import { env, topicEntries } from "@/lib/server/data";
import { detailsStore } from "@/lib/server/details";
import { leftToday, parsePost, spentToday } from "@/lib/post";
import { toMicros } from "@wagewright/core";

export interface PostState {
  error?: string;
}

const g = globalThis as unknown as { __wwLastPost?: number };
const GAP_MS = 20_000;

/**
 * Posts a task from the demo poster account: puts the budget in escrow, saves the
 * details off chain and announces the task on the board topic. Testnet only, until
 * posting from the visitor's own wallet is wired in.
 */
export async function postTask(_prev: PostState, data: FormData): Promise<PostState> {
  const e = env();
  const c = e.cfg;
  if (c.HEDERA_NETWORK !== "testnet")
    return { error: "Posting from this page only runs on testnet." };
  if (!c.DEMO_POSTER_ID || !c.DEMO_POSTER_KEY || !c.ESCROW_ID || !c.BOARD_TOPIC_ID) {
    return {
      error:
        "This app can't post yet: .env needs DEMO_POSTER_ID, DEMO_POSTER_KEY, ESCROW_ID and BOARD_TOPIC_ID.",
    };
  }
  const form = Object.fromEntries(
    [...data.entries()].map(([k, v]) => [k, typeof v === "string" ? v : undefined]),
  );
  const input = parsePost(form);
  if ("error" in input) return input;
  const store = detailsStore();
  if (!store) return { error: "Couldn't open the details store (data/details.db)." };
  const spent = spentToday(
    await topicEntries(e.net, c.BOARD_TOPIC_ID),
    c.DEMO_POSTER_ID,
    Date.now(),
  );
  if (spent + toMicros(input.budget) > toMicros(c.WEB_POST_DAILY_CAP)) {
    const left = leftToday(c.WEB_POST_DAILY_CAP, spent);
    return {
      error:
        left === "0"
          ? `This page has used its ${c.WEB_POST_DAILY_CAP} USDC for today. Try again tomorrow.`
          : `Only ${left} USDC is left of this page's ${c.WEB_POST_DAILY_CAP} USDC a day. Lower the budget.`,
    };
  }
  if (Date.now() - (g.__wwLastPost ?? 0) < GAP_MS)
    return { error: "One post every 20 seconds, please. Try again in a moment." };
  g.__wwLastPost = Date.now();

  const taskId = `web-${Date.now().toString(36)}`;
  const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
  const client = makeClient(e.net.network, poster);
  try {
    const escrowTx = await transferUsdc(client, {
      tokenId: c.USDC_TOKEN_ID,
      from: poster,
      to: c.ESCROW_ID,
      amount: input.budget,
      memo: `Wagewright escrow ${taskId}`,
    });
    const detailsHash = store.put("task", { title: input.title, ...input.details });
    await publish(client, c.BOARD_TOPIC_ID, {
      v: 1,
      type: "task.posted",
      taskId,
      kind: input.kind,
      budget: input.budget,
      deadline: new Date(Date.now() + input.minutes * 60_000).toISOString(),
      poster: c.DEMO_POSTER_ID,
      detailsHash,
      escrowTx,
      ...(input.for ? { for: input.for } : {}),
    });
  } catch (err) {
    return {
      error: `Hedera didn't take it: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    };
  } finally {
    client.close();
  }
  redirect(`/board/${taskId}`);
}
