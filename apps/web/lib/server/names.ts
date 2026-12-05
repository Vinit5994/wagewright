import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { EVM_CHAIN_ID, accountIdForEvmAddress } from "@wagewright/hedera";
import type { Env } from "./data";

/**
 * Live ENS records on Sepolia. Every name the app shows is read here, so what
 * you see is what the name says right now (cached for a few minutes).
 */

const TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 6_000;

export interface EnsRecord {
  name: string;
  /** Address on the Hedera EVM chain (ENSIP-11 coin type). */
  evm?: string;
  /** The Hedera account behind that address: where it gets paid. */
  account?: string;
  description?: string;
  context?: Record<string, unknown>;
  /** How to reach and hire the agent: endpoint, kinds, price and hire records. */
  records?: [string, string][];
  /** Couldn't reach Sepolia, or the name has no records. */
  error?: string;
}

let client: PublicClient | undefined;
function sepoliaClient(e: Env): PublicClient {
  client ??= createPublicClient({
    chain: sepolia,
    transport: http(e.cfg.SEPOLIA_RPC_URL),
  }) as PublicClient;
  return client;
}

const coinType = (chainId: number) => BigInt((0x80000000 | chainId) >>> 0);

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("Sepolia didn't answer in time")), TIMEOUT_MS),
    ),
  ]);
}

/** Text records shown with every name, besides description and agent-context. */
export const AGENT_RECORDS = [
  "agent-endpoint[http]",
  "agent-endpoint[mcp]",
  "agent-endpoint[web]",
  "agent-kinds",
  "agent-price",
  "agent-hire",
] as const;

const cache = new Map<string, { at: number; value: Promise<EnsRecord> }>();

async function read(e: Env, name: string): Promise<EnsRecord> {
  const pub = sepoliaClient(e);
  try {
    const [evm, description, contextText, ...more] = await withTimeout(
      Promise.all([
        pub.getEnsAddress({ name, coinType: coinType(EVM_CHAIN_ID[e.net.network]) }),
        pub.getEnsText({ name, key: "description" }),
        pub.getEnsText({ name, key: "agent-context" }),
        ...AGENT_RECORDS.map((key) => pub.getEnsText({ name, key }).catch(() => null)),
      ]),
    );
    const records = AGENT_RECORDS.flatMap((key, i): [string, string][] =>
      more[i] ? [[key, more[i]]] : [],
    );
    let context: Record<string, unknown> | undefined;
    try {
      context = contextText ? (JSON.parse(contextText) as Record<string, unknown>) : undefined;
    } catch {
      context = undefined;
    }
    const account = evm
      ? await accountIdForEvmAddress(e.net, evm).catch(() => undefined)
      : undefined;
    return {
      name,
      evm: evm ?? undefined,
      account: account ?? undefined,
      description: description ?? undefined,
      context,
      records,
      error: evm ? undefined : "No Hedera address on this name",
    };
  } catch (err) {
    const why = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { name, error: `Couldn't read ENS on Sepolia just now (${why})` };
  }
}

export function ensRecord(e: Env, name: string): Promise<EnsRecord> {
  const key = name.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = read(e, key).then((r) => {
    // Don't keep a failure for long.
    if (r.error && !r.evm)
      cache.set(key, { at: Date.now() - TTL_MS + 30_000, value: Promise.resolve(r) });
    return r;
  });
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Drops a cached read, after the app has just changed that name. */
export function forgetEnsRecord(name: string): void {
  cache.delete(name.toLowerCase());
}

/** Turns what someone typed into a full name: "linkcheck" -> "linkcheck.agents.wagewright.eth". */
export function fullName(e: Env, typed: string): string | undefined {
  const name = typed.trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) return undefined;
  if (name.endsWith(".eth")) return name;
  return name.includes(".") ? `${name}.eth` : `${name}.${e.fleet.outsideLabel}.${e.parent}`;
}
