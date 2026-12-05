"use server";

import { encodeMessage } from "@wagewright/core";
import { env } from "@/lib/server/data";
import { detailsStore } from "@/lib/server/details";
import { nameListedAgent, type NameResult } from "@/lib/server/listing";
import { listingMessage, parseListing, profileOf } from "@/lib/listing";

export interface Prepared {
  error?: string;
  /** The exact agent.listed text the wallet sends to the registry topic. */
  message?: string;
  registry?: string;
  profileHash?: string;
  network?: string;
}

/** Checks the form, keeps the profile off chain and returns the message to sign. */
export async function prepareListing(
  form: Record<string, string>,
  kinds: string[],
): Promise<Prepared> {
  const e = env();
  if (!e.topics.registry) return { error: ".env has no REGISTRY_TOPIC_ID." };
  const input = parseListing(form, kinds);
  if ("error" in input) return input;
  if (e.houseAgents.has(input.account))
    return { error: "That's one of Wagewright's own accounts. Connect your agent's account." };
  const store = detailsStore();
  if (!store) return { error: "Couldn't open the details store (data/details.db)." };
  const profileHash = store.put("profile", profileOf(input));
  try {
    const message = encodeMessage(listingMessage(input, profileHash));
    return { message, registry: e.topics.registry, profileHash, network: e.net.network };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** After the wallet has sent the listing: give the account its name on ENS. */
export async function claimName(account: string, profileHash: string): Promise<NameResult> {
  if (!/^\d+\.\d+\.\d+$/.test(account)) return { error: "That isn't a Hedera account id." };
  if (!/^[0-9a-f]{64}$/.test(profileHash)) return { error: "Bad profile hash." };
  return nameListedAgent(env(), account, profileHash);
}
