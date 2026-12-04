import {
  fromMicros,
  gatewayUrl,
  loadConfig,
  requireConfig,
  salesUrl,
  toMicros,
  type MessageOf,
} from "@wagewright/core";
import { payingFetch, settlementOf } from "@wagewright/gateway/client";
import type { Report } from "@wagewright/specialists";
import {
  hashscan,
  makeClient,
  networkInfo,
  readTopic,
  signer,
  tokenBalanceMicros,
  transferUsdc,
} from "@wagewright/hedera";

/**
 * Buys one check from Wagewright over x402, the way any outside client would:
 * read the price list, get a quote, pay in USDC on Hedera, get the report back.
 * Then it checks the sale on the books topic and every balance.
 *
 *   pnpm gateway, pnpm specialists, pnpm agent   (running)
 *   pnpm check:buy [readme|audit|x402] [--repo owner/name] [--account 0.0.x] [--fund]
 *
 * It pays from the demo poster, which is one of ours, so the sale is booked as
 * internal. Set CHECK_BUYER_ID and CHECK_BUYER_KEY to pay from another account
 * (an outside client), and the sale is booked as external.
 */

type Kind = "readme" | "audit" | "x402";
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const fund = args.includes("--fund") ? (args.splice(args.indexOf("--fund"), 1), true) : false;
const repo = flag("--repo") ?? "hiero-ledger/hiero-sdk-js";
const auditAccount = flag("--account");
const which = (args[0] ?? "readme") as Kind;
if (!["readme", "audit", "x402"].includes(which)) {
  console.error("Usage: pnpm check:buy [readme|audit|x402] [--repo owner/name] [--account 0.0.x]");
  process.exit(1);
}

const cfg = loadConfig();
const c = requireConfig(
  cfg,
  "BOOKS_TOPIC_ID",
  "MAIN_AGENT_ID",
  "GATEWAY_ID",
  "README_REVIEWER_ID",
  "LEDGER_AUDITOR_ID",
  "X402_TESTER_ID",
  "DEMO_POSTER_ID",
  "DEMO_POSTER_KEY",
);
const net = networkInfo(cfg);
const token = cfg.USDC_TOKEN_ID;
const outsideId = process.env.CHECK_BUYER_ID?.trim();
const outsideKey = process.env.CHECK_BUYER_KEY?.trim();
const buyer =
  outsideId && outsideKey
    ? { id: outsideId, key: outsideKey, name: "buyer" }
    : { id: c.DEMO_POSTER_ID, key: c.DEMO_POSTER_KEY, name: "demo poster" };
const sales = salesUrl(cfg);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CHECKS = {
  readme: {
    kind: "readme-review",
    worker: c.README_REVIEWER_ID,
    role: "README Reviewer",
    details: () => ({ repo }),
  },
  audit: {
    kind: "ledger-audit",
    worker: c.LEDGER_AUDITOR_ID,
    role: "Ledger Auditor",
    details: () => ({ account: auditAccount ?? c.MAIN_AGENT_ID, days: 7 }),
  },
  x402: {
    kind: "x402-test",
    worker: c.X402_TESTER_ID,
    role: "x402 Tester",
    details: () => ({
      url: `${gatewayUrl(cfg)}/v1/messages`,
      method: "POST",
      body: {
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        max_tokens: 16,
      },
      maxPrice: "0.01",
    }),
  },
} as const;
const check = CHECKS[which];

const names: Record<string, string> = {
  [buyer.id]: buyer.name,
  [c.MAIN_AGENT_ID]: "Wagewright",
  [c.GATEWAY_ID]: "model gateway",
  [check.worker]: check.role,
};

const fail = (why: string): never => {
  console.log(`\n  ${why}`);
  process.exit(1);
};

async function balances(ids: string[]) {
  const out = new Map<string, bigint>();
  for (const id of ids) out.set(id, await tokenBalanceMicros(net, id, token));
  return out;
}

async function lastSequence(topicId: string): Promise<number> {
  let last = 0;
  for (;;) {
    const batch = await readTopic(net, topicId, last);
    if (batch.length === 0) return last;
    last = batch.at(-1)!.sequence;
    if (batch.length < 100) return last;
  }
}

async function main() {
  // 1. The price list and a quote: both free.
  const list = await fetch(`${sales}/v1/checks`).catch(() => undefined);
  if (!list?.ok) fail(`Can't reach ${sales}/v1/checks. Is \`pnpm agent\` running?`);
  const details = check.details();
  const quoted = await fetch(`${sales}/v1/checks/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: check.kind, details }),
  });
  const q = (await quoted.json()) as { price?: string; error?: string };
  if (!quoted.ok || !q.price) return fail(`No quote: ${q.error ?? quoted.status}`);
  console.log(
    `check buy: ${check.kind} from Wagewright at ${q.price} USDC, paid by the ${buyer.name}`,
  );

  // A specialist pays for its model calls before it is paid, so it needs a little USDC.
  const float = await tokenBalanceMicros(net, check.worker, token);
  if (float < 50_000n) {
    if (!fund) {
      fail(
        `The ${check.role} has ${fromMicros(float)} USDC. Run again with --fund to move 0.2 test USDC to it.`,
      );
    }
    const poster = signer(c.DEMO_POSTER_ID, c.DEMO_POSTER_KEY);
    const client = makeClient(net.network, poster);
    const tx = await transferUsdc(client, {
      tokenId: token,
      from: poster,
      to: check.worker,
      amount: "0.2",
      memo: `Wagewright float ${check.role}`,
    });
    client.close();
    console.log(`  funded      the ${check.role} with 0.2 USDC  ${hashscan.transaction(net, tx)}`);
    for (let i = 0; i < 10 && (await tokenBalanceMicros(net, check.worker, token)) === float; i++) {
      await sleep(2000);
    }
  }

  const watched = Object.keys(names);
  const before = await balances(watched);
  const booksStart = await lastSequence(c.BOOKS_TOPIC_ID);

  // 2. Pay and get the report, in one request.
  const pay = payingFetch(
    { network: net.network, accountId: buyer.id, key: buyer.key },
    { maxPerPayment: q.price },
  );
  const res = await pay(`${sales}/v1/checks/${check.kind}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(details),
  });
  if (!res.ok) return fail(`The check answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const sold = (await res.json()) as { checkId: string; price: string; report: Report };
  const tx = settlementOf(res)?.tx;
  console.log(`  paid        ${sold.price} USDC  ${tx ? hashscan.transaction(net, tx) : ""}`);
  const report = sold.report;
  console.log(
    `  report      ${sold.checkId}, the ${report.by} on ${report.subject}: ${report.verdict}`,
  );
  for (const ch of report.checks)
    console.log(`              ${ch.status.padEnd(8)} ${ch.label}: ${ch.detail}`);
  for (const line of report.summary.split("\n").filter(Boolean).slice(0, 6)) {
    console.log(`              ${line}`);
  }
  for (const sp of report.spend) console.log(`              spent ${sp.amount} USDC on ${sp.what}`);

  // 3. The sale on the books topic.
  let booked: MessageOf<"job.booked"> | undefined;
  for (let last = booksStart, i = 0; !booked && i < 40; i++) {
    for (const e of await readTopic(net, c.BOOKS_TOPIC_ID, last)) {
      last = e.sequence;
      if (
        e.payer === c.MAIN_AGENT_ID &&
        e.message?.type === "job.booked" &&
        e.message.jobId === sold.checkId
      ) {
        booked = e.message;
      }
    }
    if (!booked) await sleep(1500);
  }
  if (!booked) return fail("Wagewright didn't book the sale within 60 s.");
  console.log("\n  Booked on the books topic:");
  for (const l of booked.income)
    console.log(`    + ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  for (const l of booked.costs) console.log(`    - ${l.amount.padStart(8)}  ${l.what} (${l.kind})`);
  console.log(`    = ${booked.profit.padStart(8)}  profit`);

  // 4. Every balance moved by what the books and the report say.
  const fee = booked.costs.find((l) => l.what === `${check.role} fee`);
  const spent = report.spend.reduce((s, l) => s + toMicros(l.amount), 0n);
  const expected = new Map<string, bigint>([
    [buyer.id, -toMicros(sold.price)],
    [c.MAIN_AGENT_ID, toMicros(booked.profit)],
    [check.worker, (fee ? toMicros(fee.amount) : 0n) - spent],
    [c.GATEWAY_ID, spent],
  ]);
  let after = await balances(watched);
  for (let i = 0; i < 10 && after.get(c.MAIN_AGENT_ID) === before.get(c.MAIN_AGENT_ID); i++) {
    await sleep(2000);
    after = await balances(watched);
  }
  const checks: [string, boolean][] = [
    ["the sale is booked at the price paid", booked.income[0]?.amount === sold.price],
    [`the ${check.role}'s fee is booked`, !!fee],
  ];
  console.log("\n  USDC balances      before      after      change   expected");
  for (const id of watched) {
    const b = before.get(id)!;
    const a = after.get(id)!;
    const want = expected.get(id)!;
    const good = id === c.GATEWAY_ID ? a - b >= want : a - b === want;
    checks.push([`${names[id]} balance`, good]);
    console.log(
      `  ${names[id]!.padEnd(16)} ${fromMicros(b).padStart(9)}  ${fromMicros(a).padStart(9)}` +
        `  ${fromMicros(a - b).padStart(9)}  ${fromMicros(want).padStart(9)} ${good ? "ok" : "WRONG"}`,
    );
  }
  for (const [what, good] of checks.slice(0, 2))
    console.log(`  ${good ? "ok   " : "WRONG"} ${what}`);
  const ok = checks.every(([, good]) => good);
  console.log(
    `\n  ${ok ? "PASS" : "FAIL"}: Wagewright sold a ${check.kind} check for ${sold.price} USDC, ` +
      `profit ${booked.profit} (${booked.income[0]?.kind})`,
  );
  console.log(`  Books: ${hashscan.topic(net, c.BOOKS_TOPIC_ID)}`);
  process.exit(ok ? 0 : 1);
}

await main();
