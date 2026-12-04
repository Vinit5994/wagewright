import { fromMicros, mirrorTxId, toMicros } from "@wagewright/core";
import { paymentTerms, settlementOf } from "@wagewright/gateway/client";
import {
  basicProblems,
  finishText,
  verdictOf,
  type Check,
  type ModelCall,
  type Report,
  type Specialist,
  type Spend,
  type Tools,
} from "./types.js";

/**
 * x402 Tester: calls an x402 endpoint unpaid to see its terms, pays it from its
 * own account if the price is within the cap, and checks that it delivered and
 * that the payment settled on Hedera.
 *
 * Details: { url, method?: "GET" | "POST", body?: JSON, maxPrice?: USDC }
 */

const CHECKS = ["asks", "hedera", "price", "delivers", "settles"] as const;
/** Most the tester pays any endpoint, whatever the task says. */
export const MAX_X402_PRICE = "0.05";
const SETTLE_LOOKS = 6;
const SETTLE_WAIT_MS = 2500;

export interface X402Target {
  url: string;
  init: RequestInit;
  maxPrice: string;
}

export function x402Target(details: unknown): X402Target | string {
  const d = (details ?? {}) as {
    url?: unknown;
    method?: unknown;
    body?: unknown;
    maxPrice?: unknown;
  };
  if (typeof d.url !== "string" || !/^https?:\/\//.test(d.url)) {
    return "the task gives no endpoint address";
  }
  const method = d.method === "POST" ? "POST" : "GET";
  const body = method === "POST" && d.body !== undefined ? JSON.stringify(d.body) : undefined;
  if (body && body.length > 20_000) return "the request body is over 20 KB";
  let maxPrice = MAX_X402_PRICE;
  if (typeof d.maxPrice === "string" && /^\d+(\.\d{1,6})?$/.test(d.maxPrice)) {
    if (toMicros(d.maxPrice) < toMicros(maxPrice)) maxPrice = fromMicros(toMicros(d.maxPrice));
  }
  return {
    url: d.url,
    init: { method, ...(body ? { body, headers: { "content-type": "application/json" } } : {}) },
    maxPrice,
  };
}

interface Seen {
  status?: number;
  error?: string;
  price?: string;
  hederaOption: boolean;
  offered: string[];
  paidStatus?: number;
  paidError?: string;
  delivered?: number;
  tx?: string;
  settled?: string;
}

async function observe(t: X402Target, tools: Tools): Promise<Seen> {
  const seen: Seen = { hederaOption: false, offered: [] };
  let res: Response;
  try {
    res = await tools.request(t.url, t.init);
  } catch (err) {
    return { ...seen, error: String(err instanceof Error ? err.message : err) };
  }
  seen.status = res.status;
  const text = await res.text();
  if (res.status !== 402) return seen;
  const terms = paymentTerms(res, text);
  const network = `hedera:${tools.network}`;
  seen.offered = (terms?.accepts ?? []).map((a) => `${a.scheme} on ${a.network}`);
  const ours = terms?.accepts.find(
    (a) => a.network === network && a.asset === tools.usdcTokenId && a.scheme === "exact",
  );
  if (!ours) return seen;
  seen.hederaOption = true;
  const amount =
    (ours as { amount?: string; maxAmountRequired?: string }).amount ??
    (ours as { maxAmountRequired?: string }).maxAmountRequired;
  if (!amount || !/^\d+$/.test(amount)) return seen;
  seen.price = fromMicros(BigInt(amount));
  if (BigInt(amount) > toMicros(t.maxPrice)) return seen;

  try {
    const paid = await tools.paidRequest(t.url, t.init, t.maxPrice);
    seen.paidStatus = paid.status;
    seen.delivered = (await paid.text()).length;
    seen.tx = settlementOf(paid)?.tx;
  } catch (err) {
    seen.paidError = String(err instanceof Error ? err.message : err);
    return seen;
  }
  // The mirror node runs a few seconds behind consensus, so look a few times.
  for (let i = 0; seen.tx && !seen.settled && i < SETTLE_LOOKS; i++) {
    if (i > 0) await tools.sleep(SETTLE_WAIT_MS);
    try {
      const found = await tools.mirror<{ transactions?: { result: string }[] }>(
        `/api/v1/transactions/${mirrorTxId(seen.tx)}`,
      );
      seen.settled = found.transactions?.[0]?.result;
    } catch {
      seen.settled = undefined;
    }
  }
  return seen;
}

export function x402Checks(t: X402Target, s: Seen, network: string): Check[] {
  const c = (id: string, label: string, status: Check["status"], detail: string): Check => ({
    id,
    label,
    status,
    detail,
  });
  const unknown = (id: string, label: string, why: string) => c(id, label, "unknown", why);
  const asks =
    s.error !== undefined
      ? unknown("asks", "Asks for payment", `couldn't reach it: ${s.error}`)
      : c(
          "asks",
          "Asks for payment",
          s.status === 402 ? "met" : "not-met",
          `unpaid call answered ${s.status}`,
        );
  if (s.status !== 402) {
    return [
      asks,
      unknown("hedera", "Takes USDC on Hedera", "no payment terms"),
      unknown("price", "Price within the cap", "no payment terms"),
      unknown("delivers", "Delivers after payment", "not paid"),
      unknown("settles", "Payment settles on Hedera", "not paid"),
    ];
  }
  const hedera = c(
    "hedera",
    "Takes USDC on Hedera",
    s.hederaOption ? "met" : "not-met",
    s.hederaOption
      ? `exact USDC payment on hedera:${network}`
      : `offers: ${s.offered.join(", ") || "nothing readable"}`,
  );
  const priceOk = s.price !== undefined && toMicros(s.price) <= toMicros(t.maxPrice);
  const price = s.price
    ? c(
        "price",
        "Price within the cap",
        priceOk ? "met" : "not-met",
        `${s.price} USDC, cap ${t.maxPrice}`,
      )
    : unknown("price", "Price within the cap", "no Hedera USDC price");
  if (!priceOk) {
    return [
      asks,
      hedera,
      price,
      unknown("delivers", "Delivers after payment", "not paid"),
      unknown("settles", "Payment settles on Hedera", "not paid"),
    ];
  }
  const delivers = s.paidError
    ? c(
        "delivers",
        "Delivers after payment",
        "not-met",
        `payment failed: ${s.paidError.slice(0, 120)}`,
      )
    : c(
        "delivers",
        "Delivers after payment",
        s.paidStatus! >= 200 && s.paidStatus! < 300 && (s.delivered ?? 0) > 0 ? "met" : "not-met",
        `paid call answered ${s.paidStatus} with ${s.delivered ?? 0} bytes`,
      );
  const settles = !s.tx
    ? c(
        "settles",
        "Payment settles on Hedera",
        s.paidError ? "unknown" : "not-met",
        "no settlement reported",
      )
    : c(
        "settles",
        "Payment settles on Hedera",
        s.settled === "SUCCESS" ? "met" : s.settled ? "not-met" : "unknown",
        `${s.tx}: ${s.settled ?? "not on the mirror node yet"}`,
      );
  return [asks, hedera, price, delivers, settles];
}

export function x402Summary(t: X402Target, checks: Check[], maxTokens: number): ModelCall {
  const list = checks.map((c) => `- ${c.label}: ${c.status} (${c.detail})`).join("\n");
  return {
    system:
      "You are the x402 Tester. You get the results of testing an x402 paid endpoint. Write at most 80 words: " +
      "whether it works for an agent paying in USDC on Hedera, and the one thing to fix if not. Use only the results given.",
    messages: [
      {
        role: "user",
        content: `Endpoint ${t.init.method} ${new URL(t.url).origin}${new URL(t.url).pathname}\n\n${list}`,
      },
    ],
    max_tokens: Math.min(maxTokens, 450),
  };
}

export const x402Tester: Specialist = {
  kind: "x402-test",
  role: "x402 Tester",

  estimate(task, tools) {
    const t = x402Target(task.details);
    if (typeof t === "string") return { ok: false, reason: t };
    return {
      ok: true,
      subject: t.url,
      inference: tools.quote(x402Summary(t, [], task.maxTokens)),
      outside: t.maxPrice,
    };
  },

  async solve(task, tools) {
    const t = x402Target(task.details);
    if (typeof t === "string") throw new Error(t);
    const seen = await observe(t, tools);
    const checks = x402Checks(t, seen, tools.network);
    const answer = await tools.ask(x402Summary(t, checks, task.maxTokens));
    const spend: Spend[] = [];
    if (seen.tx && seen.price)
      spend.push({ what: "x402 payment", amount: seen.price, tx: seen.tx });
    if (answer.tx) spend.push({ what: "model call", amount: answer.price, tx: answer.tx });
    const report: Report = {
      kind: "x402-test",
      taskId: task.taskId,
      by: "x402 Tester",
      subject: t.url,
      verdict: verdictOf(checks),
      checks,
      summary: finishText(answer.text, answer.cut),
      spend,
    };
    return report;
  },

  checklist: (report) => basicProblems(report, CHECKS),
};
