import { fromMicros, profitOf, toMicros, type BookLine, type TopicMessage } from "@wagewright/core";

/**
 * Keeps the main agent's HBAR up so it can pay its own Hedera fees: when HBAR
 * falls below the floor, it swaps a little USDC for HBAR on SaucerSwap and books
 * the USDC it spent as an external cost.
 */

export interface GasOptions {
  /** HBAR floor. */
  minHbar: number;
  /** USDC per top-up. */
  swapUsdc: string;
  /** USDC kept back: no top-up would take the balance below it. */
  reserveMicros: bigint;
  /** Slippage allowed on the quote, in basis points. */
  slippageBps?: number;
  /** Least time between top-ups. */
  cooldownMs?: number;
}

export interface GasDeps {
  hbarTinybars(): Promise<bigint>;
  usdcMicros(): Promise<bigint>;
  quote(usdcIn: bigint): Promise<{ tinybarsOut: bigint }>;
  swap(usdcIn: bigint, minTinybars: bigint): Promise<{ swapTx: string }>;
  postBooks(msg: TopicMessage): Promise<{ sequence: number }>;
  now(): number;
  log(line: string): void;
}

export type GasStep =
  | { action: "none"; why: string }
  | { action: "swapped"; usdc: string; minHbar: string; tx: string };

const hbar = (t: bigint) => (Number(t) / 1e8).toFixed(4);

export class GasKeeper {
  private lastSwap = 0;
  private lastProblem?: string;

  constructor(
    private readonly opts: GasOptions,
    private readonly deps: GasDeps,
  ) {}

  /** Checks HBAR once and tops it up if it is low. Never throws. */
  async check(): Promise<GasStep> {
    try {
      return await this.step();
    } catch (err) {
      const why = `gas top-up failed: ${err instanceof Error ? err.message : String(err)}`;
      if (why !== this.lastProblem) this.deps.log(why);
      this.lastProblem = why;
      return { action: "none", why };
    }
  }

  private async step(): Promise<GasStep> {
    const tinybars = await this.deps.hbarTinybars();
    const floor = BigInt(Math.round(this.opts.minHbar * 1e8));
    if (tinybars >= floor) return { action: "none", why: `${hbar(tinybars)} HBAR is enough` };
    if (this.deps.now() - this.lastSwap < (this.opts.cooldownMs ?? 30 * 60_000)) {
      return { action: "none", why: "topped up recently" };
    }
    const usdcIn = toMicros(this.opts.swapUsdc);
    const usdc = await this.deps.usdcMicros();
    if (usdc - usdcIn < this.opts.reserveMicros) {
      return { action: "none", why: `USDC ${fromMicros(usdc)} is too close to the reserve` };
    }
    const { tinybarsOut } = await this.deps.quote(usdcIn);
    const minOut = (tinybarsOut * BigInt(10_000 - (this.opts.slippageBps ?? 300))) / 10_000n;
    this.lastSwap = this.deps.now();
    const { swapTx } = await this.deps.swap(usdcIn, minOut);
    const costs: BookLine[] = [
      {
        what: "HBAR for gas (SaucerSwap)",
        amount: this.opts.swapUsdc,
        tx: swapTx,
        kind: "external",
      },
    ];
    await this.deps.postBooks({
      v: 1,
      type: "job.booked",
      jobId: `gas-${this.deps.now().toString(36)}`,
      income: [],
      costs,
      profit: profitOf([], costs),
    });
    this.lastProblem = undefined;
    this.deps.log(
      `gas: HBAR was ${hbar(tinybars)}, under ${this.opts.minHbar}; swapped ${this.opts.swapUsdc} USDC ` +
        `for at least ${hbar(minOut)} HBAR on SaucerSwap (${swapTx})`,
    );
    return { action: "swapped", usdc: this.opts.swapUsdc, minHbar: hbar(minOut), tx: swapTx };
  }
}
