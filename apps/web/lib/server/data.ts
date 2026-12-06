import { connection } from "next/server";
import { FLEET, OUTSIDE_AGENTS_LABEL, loadConfig, type Config } from "@wagewright/core";
import {
  getAccountBalance,
  networkInfo,
  readTopic,
  type NetworkInfo,
  type TopicEntry,
} from "@wagewright/hedera";
import {
  directory,
  jobsFrom,
  latestStatus,
  listingsFrom,
  tasksFrom,
  type Directory,
  type Entry,
  type FleetIds,
  type JobView,
  type Listing,
  type TaskView,
} from "../view";

/** How far behind the wall clock we take the mirror node to be caught up. */
const MIRROR_GRACE_MS = 5_000;
/** Topics are re-read at most this often; pages refresh every few seconds. */
const TOPIC_TTL_MS = 2_000;
const BALANCE_TTL_MS = 15_000;

export interface Env {
  cfg: Config;
  net: NetworkInfo;
  fleet: FleetIds;
  houseAgents: ReadonlySet<string>;
  mainAgent?: string;
  auctioneer?: string;
  topics: { board?: string; books?: string; registry?: string };
  parent: string;
}

export function env(): Env {
  const cfg = loadConfig();
  const parent = `${cfg.ENS_LABEL}.eth`;
  const ours = FLEET.flatMap((m) => {
    const account = cfg[`${m.envPrefix}_ID`];
    return account
      ? [{ account, role: m.role, label: m.label, summary: m.summary, kinds: m.kinds, fee: m.fee }]
      : [];
  });
  const others: Record<string, string> = {};
  if (cfg.ESCROW_ID) others[cfg.ESCROW_ID] = "Board escrow";
  if (cfg.BOARD_FEE_ID) others[cfg.BOARD_FEE_ID] = "Board fee";
  if (cfg.DEMO_POSTER_ID) others[cfg.DEMO_POSTER_ID] = "Demo poster";
  for (const id of cfg.OWN_ACCOUNTS) others[id] ??= "Builder's account";
  return {
    cfg,
    net: networkInfo(cfg),
    fleet: { parent, ours, others, outsideLabel: OUTSIDE_AGENTS_LABEL },
    houseAgents: new Set(ours.map((o) => o.account)),
    mainAgent: cfg.MAIN_AGENT_ID,
    auctioneer: cfg.ESCROW_ID,
    topics: {
      board: cfg.BOARD_TOPIC_ID,
      books: cfg.BOOKS_TOPIC_ID,
      registry: cfg.REGISTRY_TOPIC_ID,
    },
    parent,
  };
}

// ---------- Topic reader: keeps what it has read and only fetches what's new ----------

interface TopicCache {
  entries: TopicEntry[];
  readAt: number;
  pending?: Promise<TopicEntry[]>;
}

const g = globalThis as unknown as { __wwTopics?: Map<string, TopicCache> };
const caches = (g.__wwTopics ??= new Map());

async function fetchNew(
  net: NetworkInfo,
  topicId: string,
  cache: TopicCache,
): Promise<TopicEntry[]> {
  for (;;) {
    const batch = await readTopic(net, topicId, cache.entries.at(-1)?.sequence ?? 0);
    cache.entries.push(...batch);
    if (batch.length < 100) break;
  }
  cache.readAt = Date.now();
  return cache.entries;
}

export async function topicEntries(
  net: NetworkInfo,
  topicId: string | undefined,
): Promise<Entry[]> {
  if (!topicId) return [];
  const key = `${net.mirrorNodeUrl}|${topicId}`;
  let cache = caches.get(key);
  if (!cache) caches.set(key, (cache = { entries: [], readAt: 0 }));
  if (Date.now() - cache.readAt < TOPIC_TTL_MS) return cache.entries;
  cache.pending ??= fetchNew(net, topicId, cache).finally(() => {
    cache!.pending = undefined;
  });
  return cache.pending;
}

// ---------- One read of everything a page shows ----------

export interface Snapshot {
  env: Env;
  nowMs: number;
  board: Entry[];
  books: Entry[];
  registry: Entry[];
  tasks: TaskView[];
  jobs: JobView[];
  listings: Listing[];
  dir: Directory;
  status: ReturnType<typeof latestStatus>;
  /** Set when the mirror node couldn't be read; the page shows what it has. */
  error?: string;
  /** Set when .env is missing the topic or account ids. */
  missing: string[];
}

export async function snapshot(): Promise<Snapshot> {
  await connection();
  const e = env();
  const missing = [
    ["BOARD_TOPIC_ID", e.topics.board],
    ["BOOKS_TOPIC_ID", e.topics.books],
    ["REGISTRY_TOPIC_ID", e.topics.registry],
    ["MAIN_AGENT_ID", e.mainAgent],
    ["ESCROW_ID", e.auctioneer],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k!);

  let error: string | undefined;
  const safe = (p: Promise<Entry[]>) =>
    p.catch((err: unknown) => {
      error = err instanceof Error ? err.message : String(err);
      return [] as Entry[];
    });
  const [board, books, registry] = await Promise.all([
    safe(topicEntries(e.net, e.topics.board)),
    safe(topicEntries(e.net, e.topics.books)),
    safe(topicEntries(e.net, e.topics.registry)),
  ]);

  const nowMs = Date.now();
  const nowNs = BigInt(nowMs - MIRROR_GRACE_MS) * 1_000_000n;
  const listings = listingsFrom(registry, `${OUTSIDE_AGENTS_LABEL}.${e.parent}`);
  const tasks = e.auctioneer
    ? tasksFrom(board, { auctioneer: e.auctioneer, houseAgents: e.houseAgents, nowNs })
    : [];
  return {
    env: e,
    nowMs,
    board,
    books,
    registry,
    tasks,
    jobs: e.mainAgent ? jobsFrom(books, e.mainAgent) : [],
    listings,
    dir: directory(e.fleet, listings),
    status: e.mainAgent ? latestStatus(books, e.mainAgent) : {},
    error,
    missing,
  };
}

// ---------- Balances ----------

export interface Balance {
  usdc?: string;
  hbar?: string;
}

const balances = new Map<string, { at: number; value: Balance }>();

/** USDC and HBAR on an account, from the mirror node; empty if it can't be read. */
export async function balanceOf(e: Env, account: string | undefined): Promise<Balance> {
  if (!account) return {};
  const hit = balances.get(account);
  if (hit && Date.now() - hit.at < BALANCE_TTL_MS) return hit.value;
  try {
    const b = await getAccountBalance(e.net, account);
    const usdc = b.tokens.find((t) => t.token_id === e.cfg.USDC_TOKEN_ID)?.balance;
    const value = {
      usdc: usdc === undefined ? undefined : (usdc / 1e6).toFixed(2),
      hbar: (b.hbarTinybars / 1e8).toFixed(2),
    };
    balances.set(account, { at: Date.now(), value });
    return value;
  } catch {
    return hit?.value ?? {};
  }
}
