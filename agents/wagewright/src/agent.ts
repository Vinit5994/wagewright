import {
  FLEET,
  MODE_RULES,
  dailySpendMicros,
  fromMicros,
  marginAfter,
  modeFor,
  priceBid,
  profitOf,
  runwayDays,
  toMicros,
  type BoardEntry,
  type BookLine,
  type Mode,
  type TaskKind,
  type TopicMessage,
} from "@wagewright/core";
import type { SealedBid } from "@wagewright/board/bidder";
import { hireMemo } from "./direct.js";
import type { AgentState } from "./state.js";
import { auctionResults, bookedTasks, jobsOf, lastStatus, spendsOf, type Job } from "./view.js";

/** Who does each kind of job, and what the main agent pays them for it. */
export interface Hire {
  agent: string;
  role: string;
  fee: string;
  /** Set for an outside agent hired directly at its listed endpoint. */
  endpoint?: string;
  /** That agent's ENS name, which must point at `agent`. */
  ens?: string;
}

/** The specialists in our fleet, by the kind of job they do. */
export function hiresByKind(ids: Record<string, string | undefined>): Map<TaskKind, Hire> {
  const hires = new Map<TaskKind, Hire>();
  for (const m of FLEET) {
    const agent = ids[`${m.envPrefix}_ID`];
    if (!agent || !m.fee || m.envPrefix === "MAIN_AGENT") continue;
    for (const kind of m.kinds) hires.set(kind, { agent, role: m.role, fee: m.fee });
  }
  return hires;
}

export interface WorkDone {
  resultHash: string;
  /** What the main agent's own check of the result found; empty when it is complete. */
  problems: string[];
  /** A model call the main agent paid for itself on this job, if any. */
  inference?: { amount: string; tx: string };
  /** What a directly hired outside agent was paid, if it was. */
  paid?: { amount: string; tx: string };
}

/** The specialist's free look at a job before the main agent bids. */
export type Assessment = { ok: true; outside: string } | { ok: false; reason: string };

/** Tries at a job's work before the main agent stops and lets the deadline pass. */
export const MAX_WORK_ATTEMPTS = 2;

/** Everything the agent does outside its own head, so tests can swap in fakes. */
export interface AgentDeps {
  follow(topic: "board" | "books", onEntry: (e: BoardEntry) => void): () => void;
  seal(taskId: string, price: string): Promise<SealedBid>;
  reveal(bid: SealedBid): Promise<{ sequence: number }>;
  submit(taskId: string, resultHash: string): Promise<{ sequence: number }>;
  postBooks(msg: TopicMessage): Promise<{ sequence: number }>;
  balanceMicros(): Promise<bigint>;
  /** Asks the specialist whether it can do the job. */
  assess(job: Job, maxTokens: number): Promise<Assessment>;
  /** Hands the job to the specialist and checks what comes back. */
  work(job: Job, hire: Hire, maxTokens: number, attempt: number): Promise<WorkDone>;
  /** Checks that an outside agent's ENS name points at the account it listed from. */
  checkName?(hire: Hire): Promise<Assessment>;
  /** Hires an outside agent at its endpoint, pays it, and keeps its answer. */
  hireEndpoint?(job: Job, hire: Hire): Promise<WorkDone>;
  /** Pays USDC from the agent; returns the transaction id. */
  pay(to: string, amount: string, memo: string): Promise<string>;
  /** A successful payment the agent already sent with this memo, if any. */
  findSent(memo: string): Promise<string | undefined>;
  now(): number;
}

export interface AgentOptions {
  me: string;
  auctioneer: string;
  hires: Map<TaskKind, Hire>;
  /** Outside agents it can hire at their endpoints, for kinds its own team doesn't do. */
  directHires?: () => Map<TaskKind, Hire>;
  /** Accounts that are ours, so income from them is booked as internal. */
  ours: ReadonlySet<string>;
  reserveMicros: bigint;
  /** Expected Hedera fees per job, in USDC. */
  hederaFees?: string;
  /** How far behind the clock the agent reads the board, so the mirror node has caught up. */
  graceMs?: number;
  log?: (line: string) => void;
}

export interface Economics {
  balance: string;
  dailySpend: string;
  runwayDays: number;
  mode: Mode;
  margin: number;
}

/** Runway sent on the books topic when nothing is being spent yet. */
const RUNWAY_CAP_DAYS = 999;

/**
 * Wagewright, the main agent. Each tick it reads where its money and jobs stand
 * from the topics, then takes the next step on every job: bid at cost plus margin,
 * reveal, hand the work to its specialist, deliver, and once the board pays it,
 * pay the specialist and book the job's profit. Its margin follows its wins and
 * losses, and its mode follows its runway.
 */
export class Wagewright {
  private board: BoardEntry[] = [];
  private books: BoardEntry[] = [];
  private lastSeq = { board: 0, books: 0 };
  private busy = new Set<string>();
  /** A job's next step waits until the topic shows the message just posted for it. */
  private reveals = new Map<string, number>();
  private waitFor = new Map<string, { topic: "board" | "books"; sequence: number }>();
  private noted = new Map<string, string>();
  private stops: (() => void)[] = [];
  private timer?: NodeJS.Timeout;
  private balanceCache?: { at: number; micros: bigint };
  private statusPosting = false;
  private readonly log: (line: string) => void;

  constructor(
    private readonly opts: AgentOptions,
    private readonly deps: AgentDeps,
    private readonly state: AgentState,
  ) {
    this.log = opts.log ?? ((line) => console.log(line));
  }

  start(): void {
    for (const topic of ["board", "books"] as const) {
      this.stops.push(
        this.deps.follow(topic, (e) => {
          this[topic].push(e);
          this.lastSeq[topic] = Math.max(this.lastSeq[topic], e.sequence);
        }),
      );
    }
    this.timer = setInterval(() => void this.tick(), 1000);
  }

  stop(): void {
    this.stops.forEach((s) => s());
    if (this.timer) clearInterval(this.timer);
  }

  /** Its own specialists first, then outside agents hired at their endpoints. */
  private hiresNow(): Map<TaskKind, Hire> {
    const all = new Map(this.opts.directHires?.() ?? []);
    for (const [kind, hire] of this.opts.hires) all.set(kind, hire);
    return all;
  }

  private nowNs(): bigint {
    return BigInt(this.deps.now() - (this.opts.graceMs ?? 2000)) * 1_000_000n;
  }

  private async balance(): Promise<bigint> {
    const now = this.deps.now();
    if (this.balanceCache && now - this.balanceCache.at < 15_000) return this.balanceCache.micros;
    const micros = await this.deps.balanceMicros();
    this.balanceCache = { at: now, micros };
    return micros;
  }

  /** Balance, spend, runway, mode and margin as they stand now. */
  async economics(): Promise<Economics> {
    const balance = await this.balance();
    const daily = dailySpendMicros(spendsOf(this.books, this.opts.me), this.deps.now());
    const runway = runwayDays(balance, daily);
    return {
      balance: fromMicros(balance),
      dailySpend: fromMicros(daily),
      runwayDays: runway,
      mode: modeFor(balance, runway, this.opts.reserveMicros),
      margin: marginAfter(auctionResults(this.board, this.opts.me, this.nowNs())),
    };
  }

  private note(key: string, value: string, line: string): void {
    if (this.noted.get(key) === value) return;
    this.noted.set(key, value);
    this.log(line);
  }

  async tick(): Promise<void> {
    const econ = await this.economics();
    await this.announce(econ);
    const hires = this.hiresNow();
    const jobs = jobsOf(this.board, {
      me: this.opts.me,
      auctioneer: this.opts.auctioneer,
      kinds: [...hires.keys()],
      nowNs: this.nowNs(),
      booked: bookedTasks(this.books, this.opts.me),
    });
    for (const job of jobs) {
      if (this.busy.has(job.taskId)) continue;
      const wait = this.waitFor.get(job.taskId);
      if (wait && wait.sequence > this.lastSeq[wait.topic]) continue;
      this.busy.add(job.taskId);
      try {
        await this.step(job, econ, hires);
      } catch (err) {
        const why = String(err instanceof Error ? err.message : err);
        this.note(
          `${job.taskId}:error`,
          why,
          `job ${job.taskId}: ${job.phase} failed, will retry: ${why}`,
        );
      } finally {
        this.busy.delete(job.taskId);
      }
    }
  }

  /** Posts a `status` on the books topic when the mode changes. */
  private async announce(econ: Economics): Promise<void> {
    if (this.statusPosting) return;
    const last = lastStatus(this.books, this.opts.me);
    const pending = this.noted.get("status-posted");
    if (last?.mode === econ.mode || pending === econ.mode) return;
    this.statusPosting = true;
    try {
      const runway = Math.min(RUNWAY_CAP_DAYS, Math.round(econ.runwayDays * 10) / 10);
      await this.deps.postBooks({
        v: 1,
        type: "status",
        agent: this.opts.me,
        balance: econ.balance,
        runwayDays: runway,
        mode: econ.mode,
      });
      this.noted.set("status-posted", econ.mode);
      this.log(
        `mode ${econ.mode}: balance ${econ.balance} USDC, spending ${econ.dailySpend}/day, ` +
          `runway ${Number.isFinite(econ.runwayDays) ? `${runway} days` : "open-ended"}, margin ${econ.margin}%`,
      );
    } finally {
      this.statusPosting = false;
    }
  }

  private async step(job: Job, econ: Economics, hires: Map<TaskKind, Hire>): Promise<void> {
    const { taskId } = job;
    // Once a job's work is done, the hire saved with it stands, even if listings change.
    const hire = this.state.work(taskId)?.hire ?? hires.get(job.task.kind);
    if (!hire) return;
    const rules = MODE_RULES[econ.mode];
    switch (job.phase) {
      case "can-bid": {
        if (this.state.bid(taskId) || this.state.skipped(taskId)) return;
        if (!rules.bidding) {
          return this.note(taskId, "paused", `job ${taskId}: not bidding, paused at the reserve`);
        }
        if (hire.endpoint && !rules.outsideInputs) {
          this.state.skip(taskId, "needs an outside hire");
          return this.log(
            `job ${taskId}: skipped, it needs an outside hire and the agent is in ${econ.mode} mode`,
          );
        }
        const look = hire.endpoint
          ? ((await this.deps.checkName?.(hire)) ?? {
              ok: false as const,
              reason: "no way to check its ENS name",
            })
          : await this.deps.assess(job, rules.maxTokens);
        if (!look.ok) {
          this.state.skip(taskId, look.reason);
          return this.log(
            hire.endpoint
              ? `job ${taskId}: skipped, can't hire ${hire.ens}: ${look.reason}`
              : `job ${taskId}: skipped, the ${hire.role} says ${look.reason}`,
          );
        }
        if (toMicros(look.outside) > 0n && !rules.outsideInputs) {
          this.state.skip(taskId, "needs an outside payment");
          return this.log(
            `job ${taskId}: skipped, it needs an outside payment and the agent is in ${econ.mode} mode`,
          );
        }
        // The specialist's fee covers its own model calls and outside payments; an outside
        // agent's listed price is all it costs.
        const plan = priceBid(
          job.task.budget,
          { specialistFee: hire.fee, inference: "0", hederaFees: this.opts.hederaFees ?? "0.002" },
          econ.margin,
          rules,
        );
        if (!plan.bid) {
          this.state.skip(taskId, plan.skip ?? "no bid");
          return this.log(`job ${taskId}: skipped, ${plan.skip}`);
        }
        const sealed = await this.deps.seal(taskId, plan.bid);
        this.state.saveBid(sealed);
        return this.log(
          `job ${taskId}: bid ${sealed.price} USDC on a ${job.task.budget} budget ` +
            `(cost ${plan.cost}, margin ${plan.margin}%, ${econ.mode})`,
        );
      }

      case "reveal-due": {
        const bid = this.state.bid(taskId);
        if (!bid) return this.note(taskId, "no-salt", `job ${taskId}: can't reveal, bid not saved`);
        const { sequence } = await this.deps.reveal(bid);
        this.waitFor.set(taskId, { topic: "board", sequence });
        const tries = (this.reveals.get(taskId) ?? 0) + 1;
        this.reveals.set(taskId, tries);
        return this.log(
          tries === 1
            ? `job ${taskId}: revealed ${bid.price} USDC`
            : `job ${taskId}: revealed again (the last reveal reached the board outside the reveal window)`,
        );
      }

      case "work-due": {
        const saved = this.state.work(taskId);
        const attempts = this.state.attempts(taskId);
        if (!saved && attempts >= MAX_WORK_ATTEMPTS) {
          return this.note(
            taskId,
            "gave-up",
            `job ${taskId}: result failed its checks twice; not delivering`,
          );
        }
        let done = saved;
        if (!done) {
          this.log(
            hire.endpoint
              ? `job ${taskId}: won at ${job.price} USDC, hiring ${hire.ens} at ${hire.endpoint}`
              : `job ${taskId}: won at ${job.price} USDC, handing it to the ${hire.role}`,
          );
          const fresh = hire.endpoint
            ? await this.hireEndpoint(job, hire)
            : await this.deps.work(job, hire, rules.maxTokens || 400, attempts + 1);
          this.state.countAttempt(taskId);
          if (fresh.problems.length > 0) {
            return this.log(
              `job ${taskId}: the ${hire.role}'s result failed its checks: ${fresh.problems.join("; ")}`,
            );
          }
          done = { hire, ...fresh };
          this.state.saveWork(taskId, done);
        }
        const { sequence } = await this.deps.submit(taskId, done.resultHash);
        this.waitFor.set(taskId, { topic: "board", sequence });
        return this.log(
          hire.endpoint
            ? `job ${taskId}: delivered ${hire.ens}'s answer (paid ${done.paid?.amount ?? hire.fee} USDC)`
            : `job ${taskId}: delivered the ${hire.role}'s result`,
        );
      }

      case "collect-due":
        return this.collect(job);

      case "sealed":
      case "revealed":
        return;
      case "delivered":
        return this.note(taskId, job.phase, `job ${taskId}: waiting for the poster and the board`);
      default:
        return;
    }
  }

  private async hireEndpoint(job: Job, hire: Hire): Promise<WorkDone> {
    if (!this.deps.hireEndpoint) return { resultHash: "", problems: ["direct hire is off"] };
    return this.deps.hireEndpoint(job, hire);
  }

  /** After the board pays: pay the specialist once (an outside hire is already paid), then book the job. */
  private async collect(job: Job): Promise<void> {
    const { taskId, payout } = job;
    if (!payout) return;
    const work = this.state.work(taskId);
    const hire = work?.hire ?? this.hiresNow().get(job.task.kind)!;
    let feeTx: string;
    let feeAmount = hire.fee;
    if (hire.endpoint) {
      const memo = hireMemo(taskId);
      feeTx =
        work?.paid?.tx ??
        (await this.deps.findSent(memo)) ??
        (await this.deps.pay(hire.agent, hire.fee, memo));
      feeAmount = work?.paid?.amount ?? hire.fee;
    } else {
      const memo = `Wagewright fee ${taskId}`;
      feeTx = (await this.deps.findSent(memo)) ?? (await this.deps.pay(hire.agent, hire.fee, memo));
    }

    const income: BookLine[] = [
      {
        what: "task payout",
        amount: payout.amount,
        tx: payout.payoutTx,
        kind: this.opts.ours.has(job.task.poster) ? "internal" : "external",
      },
    ];
    const costs: BookLine[] = [
      hire.endpoint
        ? {
            what: `hired ${hire.ens ?? hire.role}`.slice(0, 40),
            amount: feeAmount,
            tx: feeTx,
            kind: "external",
          }
        : { what: `${hire.role} fee`.slice(0, 40), amount: hire.fee, tx: feeTx, kind: "internal" },
    ];
    if (work?.inference) {
      costs.push({
        what: "model call",
        amount: work.inference.amount,
        tx: work.inference.tx,
        kind: "internal",
      });
    }
    const profit = profitOf(income, costs);
    const { sequence } = await this.deps.postBooks({
      v: 1,
      type: "job.booked",
      jobId: taskId,
      taskId,
      income,
      costs,
      profit,
    });
    this.waitFor.set(taskId, { topic: "books", sequence });
    this.log(
      `job ${taskId}: ${hire.endpoint ? `paid ${hire.ens}` : `paid the ${hire.role}`} ${feeAmount}, booked income ${payout.amount}, ` +
        `costs ${fromMicros(costs.reduce((s, c) => s + toMicros(c.amount), 0n))}, profit ${profit} USDC`,
    );
  }
}
