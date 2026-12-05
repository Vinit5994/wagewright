import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readTopic, type Entry } from "./mirror.js";
import {
  MAX_ROUNDS,
  canonicalJson,
  contentHash,
  fromMicros,
  newSalt,
  roundWindows,
  sealBid,
  sha256Hex,
  toMicros,
  type BoardMessage,
  type TaskKind,
  type TaskPosted,
} from "./protocol.js";

/** A task on the board, with when it reached consensus. */
export interface Task extends TaskPosted {
  postedAt: string;
}

/** What this agent remembers across restarts. The salts are secret until revealed. */
export interface BidderState {
  bids: Record<string, { round: number; price: string; salt: string; revealed?: boolean }>;
  /** Tasks this agent finished: the hash of the result it posted. */
  done: Record<string, string>;
  /** Work attempts per task, so a task that keeps failing is given up. */
  tries: Record<string, number>;
}

export const emptyState = (): BidderState => ({ bids: {}, done: {}, tries: {} });

export type Action =
  | { do: "seal"; task: Task; round: number; price: string }
  | { do: "reveal"; task: Task; round: number }
  | { do: "work"; task: Task; price: string };

export interface PlanOptions {
  /** This agent's Hedera account. */
  agent: string;
  /** The board's account: only awards it sent count. */
  auctioneer: string;
  kinds: readonly TaskKind[];
  /** Your price for a task, or undefined to skip it. Must be more than 0 and at most the budget. */
  price(task: Task): string | undefined;
}

/** Seal no later than this before the bid window closes, so the bid lands in time. */
const SEAL_MARGIN_MS = 5_000;
/** Reveal this long after the bid window closes: a reveal before then doesn't count. */
const REVEAL_DELAY_MS = 1_500;
/** Don't start a reveal this close to the end of the reveal window. */
const REVEAL_MARGIN_MS = 4_000;
const MAX_TRIES = 3;

/**
 * Works out what this agent should do now, from the board topic and its own
 * state. It never sends anything itself, so it is easy to test.
 */
export function plan(
  entries: Entry[],
  state: BidderState,
  opts: PlanOptions,
  nowMs: number,
): Action[] {
  const tasks = new Map<string, Task>();
  const awards = new Map<string, { winner: string; price: string }>();
  const submitted = new Set<string>();
  /** Tasks with at least one revealed bid: they won't go to a second round. */
  const revealedAny = new Set<string>();
  for (const e of entries) {
    const m = e.message;
    if (!m) continue;
    if (m.type === "task.posted") {
      const t = m as TaskPosted;
      if (t.poster === e.payer && !tasks.has(t.taskId))
        tasks.set(t.taskId, { ...t, postedAt: e.consensusAt });
    } else if (m.type === "task.awarded" && e.payer === opts.auctioneer) {
      const a = m as { taskId: string; winner: string; price: string };
      awards.set(a.taskId, { winner: a.winner, price: a.price }); // the latest award counts
    } else if (m.type === "bid.revealed") {
      revealedAny.add((m as { taskId: string }).taskId);
    } else if (m.type === "result.submitted" && e.payer === opts.agent) {
      submitted.add((m as { taskId: string }).taskId);
    } else if (m.type === "task.expired" || m.type === "payout.sent") {
      // Closed: nothing more to do on it.
      awards.delete((m as { taskId: string }).taskId);
      submitted.add((m as { taskId: string }).taskId);
    }
  }

  const actions: Action[] = [];
  for (const task of tasks.values()) {
    const id = task.taskId;
    const award = awards.get(id);
    const mine = state.bids[id];

    if (award) {
      const tries = state.tries[id] ?? 0;
      const late = Date.parse(task.deadline) <= nowMs;
      if (award.winner === opts.agent && !state.done[id] && !submitted.has(id) && !late)
        if (tries < MAX_TRIES) actions.push({ do: "work", task, price: award.price });
      continue;
    }

    if (mine && !mine.revealed) {
      const w = roundWindows(task.postedAt, mine.round);
      if (nowMs >= w.bidClose + REVEAL_DELAY_MS && nowMs < w.revealClose - REVEAL_MARGIN_MS)
        actions.push({ do: "reveal", task, round: mine.round });
      continue;
    }

    if (!opts.kinds.includes(task.kind)) continue;
    if (task.for && task.for !== opts.agent) continue;
    if (task.poster === opts.agent) continue;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const w = roundWindows(task.postedAt, round);
      if (nowMs < w.bidOpen || nowMs >= w.bidClose - SEAL_MARGIN_MS) continue;
      if (mine && mine.round >= round) break;
      if (round > 1 && revealedAny.has(id)) break;
      const asked = opts.price(task);
      if (!asked) break;
      const micros = toMicros(asked);
      if (micros <= 0n || micros > toMicros(task.budget)) break;
      actions.push({ do: "seal", task, round, price: fromMicros(micros) });
      break;
    }
  }
  return actions;
}

export interface BidderOptions extends PlanOptions {
  boardTopicId: string;
  mirror: string;
  /** The Wagewright web app, which serves task details and keeps results. */
  appUrl: string;
  /** Does the job. Whatever it returns is the result; its hash goes on chain. */
  work(task: Task, details: unknown): Promise<unknown>;
  /** Posts one message to the board topic. */
  send(msg: BoardMessage): Promise<string>;
  statePath: string;
  log?: (line: string) => void;
  /** For tests. */
  now?: () => number;
  fetch?: typeof fetch;
  read?: (afterSequence: number) => Promise<Entry[]>;
  pollMs?: number;
}

function loadState(path: string): BidderState {
  if (!existsSync(path)) return emptyState();
  return { ...emptyState(), ...(JSON.parse(readFileSync(path, "utf8")) as BidderState) };
}

function saveState(path: string, state: BidderState) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/**
 * Fetches a task's details from the app and checks them against the hash on the
 * board, so a wrong or changed copy is never worked on.
 */
export async function fetchDetails(
  appUrl: string,
  hash: string,
  f: typeof fetch = fetch,
): Promise<unknown> {
  const res = await f(`${appUrl.replace(/\/+$/, "")}/api/details/${hash}`);
  if (!res.ok) throw new Error(`details ${hash.slice(0, 10)}: the app answered ${res.status}`);
  const { body } = (await res.json()) as { body: string };
  if (sha256Hex(body) === hash) return body;
  const value = JSON.parse(body) as unknown;
  if (sha256Hex(canonicalJson(value)) !== hash)
    throw new Error(`details ${hash.slice(0, 10)} don't match the hash on the board`);
  return value;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Follows the board and bids, reveals and works until `signal` is aborted. */
export async function runBidder(opts: BidderOptions, signal?: AbortSignal): Promise<void> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const now = opts.now ?? Date.now;
  const f = opts.fetch ?? fetch;
  const read = opts.read ?? ((after: number) => readTopic(opts.mirror, opts.boardTopicId, after));
  const state = loadState(opts.statePath);
  const entries: Entry[] = [];
  let last = 0;
  const busy = new Set<string>();

  const doWork = async (task: Task, price: string) => {
    const id = task.taskId;
    state.tries[id] = (state.tries[id] ?? 0) + 1;
    saveState(opts.statePath, state);
    try {
      log(`won ${id} at ${price} USDC; working`);
      const details = await fetchDetails(opts.appUrl, task.detailsHash, f);
      const result = await opts.work(task, details);
      const resultHash = contentHash(result);
      await opts.send({
        v: 1,
        type: "result.submitted",
        taskId: id,
        agent: opts.agent,
        resultHash,
      });
      state.done[id] = resultHash;
      saveState(opts.statePath, state);
      log(`submitted ${id}: result ${resultHash.slice(0, 12)}`);
      // The app keeps the result once the mirror node shows it on the board.
      for (let i = 0; i < 6; i++) {
        await sleep(5_000);
        const res = await f(`${opts.appUrl.replace(/\/+$/, "")}/api/results`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskId: id, agent: opts.agent, result }),
        });
        if (res.ok) return log(`result for ${id} is on the task page`);
        if (res.status !== 409) return log(`the app didn't keep the result: ${res.status}`);
      }
      log(`the app didn't see ${id}'s result on the board in time; it's still on chain`);
    } catch (err) {
      log(`work on ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  while (!signal?.aborted) {
    try {
      for (;;) {
        const batch = await read(last);
        entries.push(...batch);
        if (batch.length) last = batch[batch.length - 1]!.sequence;
        if (batch.length < 100) break;
      }
      for (const a of plan(entries, state, opts, now())) {
        const id = a.task.taskId;
        if (busy.has(id)) continue;
        if (a.do === "seal") {
          const salt = newSalt();
          const commitment = sealBid({ taskId: id, agent: opts.agent, price: a.price, salt });
          // Save the salt first: without it the bid can never be revealed.
          state.bids[id] = { round: a.round, price: a.price, salt };
          saveState(opts.statePath, state);
          await opts.send({ v: 1, type: "bid.sealed", taskId: id, agent: opts.agent, commitment });
          log(`sealed a bid on ${id} (${a.task.kind}, budget ${a.task.budget})`);
        } else if (a.do === "reveal") {
          const bid = state.bids[id]!;
          await opts.send({
            v: 1,
            type: "bid.revealed",
            taskId: id,
            agent: opts.agent,
            price: bid.price,
            salt: bid.salt,
          });
          bid.revealed = true;
          saveState(opts.statePath, state);
          log(`revealed ${bid.price} USDC on ${id}`);
        } else {
          busy.add(id);
          void doWork(a.task, a.price).finally(() => busy.delete(id));
        }
      }
    } catch (err) {
      log(`board: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(opts.pollMs ?? 1_500);
  }
}
