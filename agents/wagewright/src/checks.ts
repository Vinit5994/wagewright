import { profitOf, type BookLine, type TaskKind, type TopicMessage } from "@wagewright/core";
import { SPECIALISTS, type Tools } from "@wagewright/specialists";
import type { Hire } from "./agent.js";
import type { Offer, Sold } from "./sales.js";

/** What each check does and an example of what to send, for the sales list. */
const ABOUT: Record<string, { about: string; example: Record<string, unknown> }> = {
  "ledger-audit": {
    about:
      "audits a Hedera account's last days of activity against the most profitable agent rules",
    example: { account: "0.0.11725204", days: 7 },
  },
  "x402-test": {
    about: "calls an x402 endpoint, pays it in USDC on Hedera, and checks it delivered and settled",
    example: { url: "https://example.com/paid", method: "GET", maxPrice: "0.01" },
  },
  "readme-review": {
    about: "reviews a public GitHub README against a hackathon submission checklist",
    example: { repo: "owner/name" },
  },
};

/** A specialist's estimate needs only a price quote; nothing here reaches the network. */
const quoteOnly = {
  quote: () => "0",
} as unknown as Tools;

/** One offer per kind a specialist is hired for. */
export function offersFrom(hires: Map<TaskKind, Hire>): Map<TaskKind, Offer> {
  const offers = new Map<TaskKind, Offer>();
  for (const [kind, hire] of hires) {
    const specialist = SPECIALISTS[kind];
    const about = ABOUT[kind];
    if (!specialist || !about) continue;
    offers.set(kind, {
      kind,
      role: hire.role,
      fee: hire.fee,
      ...about,
      look: (details) => {
        const est = specialist.estimate(
          { taskId: "quote", kind, budget: "0", details, maxTokens: 400 },
          quoteOnly,
        );
        return est.ok ? { ok: true, outside: est.outside } : { ok: false, reason: est.reason };
      },
    });
  }
  return offers;
}

export interface SaleBooking {
  me: string;
  hires: Map<TaskKind, Hire>;
  ours: ReadonlySet<string>;
  pay(to: string, amount: string, memo: string): Promise<string>;
  findSent(memo: string): Promise<string | undefined>;
  postBooks(msg: TopicMessage): Promise<{ sequence: number }>;
}

/** After a sale settles: pay the specialist once, then book the sale's profit. */
export async function bookSale(sold: Sold, b: SaleBooking): Promise<string> {
  const hire = b.hires.get(sold.kind);
  if (!hire) throw new Error(`no specialist for ${sold.kind}`);
  const memo = `Wagewright fee ${sold.checkId}`;
  const feeTx = (await b.findSent(memo)) ?? (await b.pay(hire.agent, hire.fee, memo));
  const income: BookLine[] = [
    {
      what: "x402 check sale",
      amount: sold.price,
      tx: sold.tx,
      kind: b.ours.has(sold.payer) ? "internal" : "external",
    },
  ];
  const costs: BookLine[] = [
    { what: `${hire.role} fee`.slice(0, 40), amount: hire.fee, tx: feeTx, kind: "internal" },
  ];
  const profit = profitOf(income, costs);
  await b.postBooks({
    v: 1,
    type: "job.booked",
    jobId: sold.checkId,
    income,
    costs,
    profit,
  });
  return `sold ${sold.kind} ${sold.checkId} to ${sold.payer} (${income[0]!.kind}) for ${sold.price}, paid the ${hire.role} ${hire.fee}, profit ${profit} USDC`;
}
