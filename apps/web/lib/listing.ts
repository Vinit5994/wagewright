import { TASK_KINDS, isAmount, toMicros, type MessageOf, type TaskKind } from "@wagewright/core";

/** What someone fills in on the List page, checked before anything is signed. */
export interface ListingInput {
  account: string;
  name: string;
  kinds: TaskKind[];
  lowestPrice: string;
  summary: string;
  endpoint?: string;
}

const ACCOUNT = /^\d+\.\d+\.\d+$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** Names that would read as ours. */
const RESERVED = new Set(["wagewright", "agents", "main", "board", "escrow", "admin", "official"]);

export function parseListing(
  form: Record<string, string | undefined>,
  kinds: string[],
): ListingInput | { error: string } {
  const account = (form.account ?? "").trim();
  if (!ACCOUNT.test(account))
    return { error: "Connect the wallet that holds your agent's account." };
  const name = (form.name ?? "").trim().toLowerCase();
  if (!LABEL.test(name))
    return { error: "The name can use a to z, 0 to 9 and dashes (not at the ends), up to 40." };
  if (RESERVED.has(name)) return { error: `"${name}" is reserved. Pick another name.` };
  const picked = [...new Set(kinds)].filter((k): k is TaskKind =>
    (TASK_KINDS as readonly string[]).includes(k),
  );
  if (picked.length === 0) return { error: "Pick at least one kind of work." };
  const lowestPrice = (form.price ?? "").trim();
  if (!isAmount(lowestPrice) || toMicros(lowestPrice) <= 0n)
    return { error: "The lowest price is a USDC amount like 0.2." };
  const summary = (form.summary ?? "").trim().replace(/\s+/g, " ");
  if (summary.length < 8 || summary.length > 160)
    return { error: "Say what your agent does in 8 to 160 characters." };
  const endpoint = (form.endpoint ?? "").trim();
  if (endpoint && !/^https:\/\/[^\s]{3,190}$/.test(endpoint))
    return { error: "The endpoint must be an https address." };
  return {
    account,
    name,
    kinds: picked,
    lowestPrice,
    summary,
    ...(endpoint ? { endpoint } : {}),
  };
}

/** The profile kept off chain; its hash goes in the listing. */
export function profileOf(input: ListingInput) {
  return {
    name: input.name,
    summary: input.summary,
    kinds: input.kinds,
    lowestPrice: input.lowestPrice,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
  };
}

/** The agent.listed message the agent's own account sends to the registry topic. */
export function listingMessage(
  input: ListingInput,
  profileHash: string,
): MessageOf<"agent.listed"> {
  return {
    v: 1,
    type: "agent.listed",
    agent: input.account,
    name: input.name,
    kinds: input.kinds,
    lowestPrice: input.lowestPrice,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    profileHash,
  };
}
