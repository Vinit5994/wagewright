import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import type { MessageOf } from "@wagewright/core";
import { EVM_CHAIN_ID } from "@wagewright/hedera";
import { listingRecords, nameOutsideAgent, resolveAgent } from "@wagewright/ens";
import { topicEntries, type Env } from "./data";
import { forgetEnsRecord } from "./names";

/**
 * Gives a newly listed agent its name under agents.<parent> on Sepolia, signed
 * by the main agent (it holds the registrar role there). Only a listing the
 * account sent itself counts, and a name already pointing at another account
 * is never moved.
 */

const WAIT_FOR_MIRROR_MS = 25_000;
const PER_ACCOUNT_GAP_MS = 60_000;

const g = globalThis as unknown as {
  __wwNaming?: Promise<unknown>;
  __wwNamedAt?: Map<string, number>;
};
const namedAt = (g.__wwNamedAt ??= new Map());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The latest listing an account sent from its own account. */
export function ownListing(
  entries: { payer?: string; message?: unknown }[],
  account: string,
): MessageOf<"agent.listed"> | undefined {
  let found: MessageOf<"agent.listed"> | undefined;
  for (const e of entries) {
    const m = e.message as MessageOf<"agent.listed"> | undefined;
    if (m?.type === "agent.listed" && m.agent === account && e.payer === account) found = m;
  }
  return found;
}

async function waitForListing(e: Env, account: string, after?: string) {
  const until = Date.now() + WAIT_FOR_MIRROR_MS;
  for (;;) {
    const entries = await topicEntries(e.net, e.topics.registry);
    const found = ownListing(entries, account);
    if (found && (!after || found.profileHash === after)) return found;
    if (Date.now() > until) return after ? undefined : found;
    await sleep(2_500);
  }
}

export interface NameResult {
  name?: string;
  already?: boolean;
  txs?: string[];
  error?: string;
}

async function name(e: Env, account: string, profileHash?: string): Promise<NameResult> {
  const c = e.cfg;
  if (!c.MAIN_AGENT_KEY || !e.topics.registry)
    return { error: ".env needs MAIN_AGENT_KEY and REGISTRY_TOPIC_ID to give out names." };
  const listing = await waitForListing(e, account, profileHash);
  if (!listing)
    return {
      error: `The mirror node doesn't show a listing sent by ${account} yet. Try again in a minute.`,
    };
  const full = `${listing.name}.${e.fleet.outsideLabel}.${e.parent}`;
  const chainId = EVM_CHAIN_ID[e.net.network];
  const transport = http(c.SEPOLIA_RPC_URL);
  const pub = createPublicClient({ chain: sepolia, transport }) as PublicClient;

  let already = false;
  try {
    const now = await resolveAgent(pub, e.net, chainId, full);
    if (now.account !== account)
      return { error: `${full} already belongs to ${now.account}. List under another name.` };
    // Already this account's: the records still follow its latest listing.
    already = true;
  } catch {
    // No address yet: the name is free.
  }

  const res = await fetch(`${e.net.mirrorNodeUrl}/api/v1/accounts/${account}`);
  const info = res.ok ? ((await res.json()) as { evm_address?: Hex }) : {};
  if (!info.evm_address) return { error: `The mirror node has no EVM address for ${account}.` };

  const wallet = createWalletClient({
    chain: sepolia,
    transport,
    account: privateKeyToAccount(c.MAIN_AGENT_KEY as Hex),
  });
  const txs: string[] = [];
  const gas = await pub.getBalance({ address: wallet.account.address });
  if (gas < parseEther("0.01") && c.ENS_OWNER_KEY) {
    const owner = createWalletClient({
      chain: sepolia,
      transport,
      account: privateKeyToAccount(c.ENS_OWNER_KEY as Hex),
    });
    const hash = await owner.sendTransaction({
      to: wallet.account.address,
      value: parseEther("0.02"),
    });
    await pub.waitForTransactionReceipt({ hash });
  }
  const price = listing.endpoint
    ? `${listing.lowestPrice} USDC a job`
    : `from ${listing.lowestPrice} USDC`;
  await nameOutsideAgent({
    pub,
    wallet,
    parent: e.parent,
    label: listing.name,
    hederaChainId: chainId,
    evm: info.evm_address,
    context: {
      name: full,
      role: "Listed outside agent",
      kinds: listing.kinds,
      price,
      hedera: { network: c.HEDERA_NETWORK, account },
      pay: "USDC on Hedera, to the account above",
      listed: e.topics.registry,
      ...(listing.endpoint ? { endpoint: listing.endpoint, hire: "direct, at the endpoint" } : {}),
    },
    description: `Outside agent listed on the ${e.parent} board, ${price}.`,
    records: listingRecords({
      kinds: listing.kinds,
      lowestPrice: listing.lowestPrice,
      endpoint: listing.endpoint,
      account,
      appUrl: c.APP_URL,
    }),
    log: (line) => {
      const url = line.match(/https:\/\/\S+/)?.[0];
      if (url) txs.push(url);
    },
  });
  forgetEnsRecord(full);
  return { name: full, txs, ...(already ? { already } : {}) };
}

/** Names one listed account at a time (one Sepolia wallet), at most once a minute each. */
export async function nameListedAgent(
  e: Env,
  account: string,
  profileHash?: string,
): Promise<NameResult> {
  const last = namedAt.get(account) ?? 0;
  if (Date.now() - last < PER_ACCOUNT_GAP_MS)
    return { error: "This account was just named. Give it a minute." };
  const run = (g.__wwNaming ?? Promise.resolve()).then(async () => {
    try {
      const r = await name(e, account, profileHash);
      if (r.name) namedAt.set(account, Date.now());
      return r;
    } catch (err) {
      return {
        error: `Naming on Sepolia failed: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
      };
    }
  });
  g.__wwNaming = run.catch(() => undefined);
  return run;
}
