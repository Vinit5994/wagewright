import express, { type Express, type Request, type Response } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import type { FacilitatorClient } from "@x402/core/server";
import type { AssetAmount, Network } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { fromMicros, toMicros, type TaskKind } from "@wagewright/core";
import { mountMcp } from "./mcp.js";

/**
 * Direct check sales over x402: no auction. A buyer posts the check's details,
 * pays the quoted price in USDC on Hedera, and gets the specialist's report back
 * in the same response. A check that fails or doesn't pass the agent's own review
 * answers with an error, which cancels the payment.
 *
 *   GET  /v1/checks          free: what's for sale, at what price, and what to send
 *   POST /v1/checks/quote    free: the price for these details, or why it can't be done
 *   POST /v1/checks/<kind>   paid: runs the check
 *   POST /mcp                the same checks as MCP tools, paid over x402 (see mcp.ts)
 */

export const SALES_MARGIN = 0.3;
/** Hedera fees the agent expects per sale (paying its specialist). */
export const SALE_HEDERA_FEES = "0.002";

export interface Offer {
  kind: TaskKind;
  role: string;
  /** What the specialist is paid per check. */
  fee: string;
  /** One line on what the check does. */
  about: string;
  /** What to send, as an example body. */
  example: Record<string, unknown>;
  /** Whether these details can be checked, and any outside spend the price must cover. */
  look(details: unknown): { ok: true; outside: string } | { ok: false; reason: string };
}

/** The price of one check: (specialist fee + Hedera fees + outside spend) plus the margin, rounded up. */
export function checkPrice(fee: string, outside = "0", margin = SALES_MARGIN): string {
  const cost = toMicros(fee) + toMicros(SALE_HEDERA_FEES) + toMicros(outside);
  const priced = (cost * BigInt(Math.round((1 + margin) * 100)) + 99n) / 100n;
  const step = 100n; // whole 0.0001 USDC
  return fromMicros(((priced + step - 1n) / step) * step);
}

export interface SaleRun {
  checkId: string;
  kind: TaskKind;
  details: unknown;
  price: string;
}

export interface SaleResult {
  resultHash: string;
  report: unknown;
}

/** One settled sale, for paying the specialist and booking it. */
export interface Sold {
  checkId: string;
  kind: TaskKind;
  price: string;
  payer: string;
  tx: string;
}

/** What a paid check sends back. */
export interface Sale extends SaleResult {
  checkId: string;
  kind: TaskKind;
  price: string;
}

export type Performed =
  { ok: true; sale: Sale } | { ok: false; status: 400 | 502 | 503; error: string };

export type Quote = { ok: true; offer: Offer; price: string } | { ok: false; reason: string };

export interface SalesOptions {
  network: "testnet" | "mainnet";
  /** The agent's account, which receives the USDC. */
  payTo: string;
  usdc: string;
  facilitator: FacilitatorClient;
  offers: Map<TaskKind, Offer>;
  /** Has the specialist do the check and the agent review it. Throws to cancel the payment. */
  run(sale: SaleRun): Promise<SaleResult>;
  /** Called once the payment settles. Errors are logged, never sent to the buyer. */
  onSold?(sold: Sold): Promise<void>;
  /** Checks running at once; more are turned away before any payment. */
  maxConcurrent?: number;
  newId?: () => string;
  syncFacilitatorOnStart?: boolean;
  /** Also sell the checks as paid MCP tools at /mcp (default on). */
  mcp?: boolean;
}

const KIND = /^[a-z0-9-]{1,32}$/;

export function createSales(opts: SalesOptions): Express {
  const network = `hedera:${opts.network}` as Network;
  const maxConcurrent = opts.maxConcurrent ?? 2;
  const newId =
    opts.newId ??
    (() => `check-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  let running = 0;

  const quote = (kind: TaskKind, details: unknown): Quote => {
    const offer = opts.offers.get(kind);
    if (!offer) return { ok: false as const, reason: `no check of kind ${kind}` };
    const look = offer.look(details);
    if (!look.ok) return look;
    return { ok: true as const, offer, price: checkPrice(offer.fee, look.outside) };
  };

  /** Runs one paid check. Never throws: a failure is an error the buyer isn't charged for. */
  const perform = async (kind: TaskKind, details: unknown): Promise<Performed> => {
    const q = quote(kind, details);
    if (!q.ok) return { ok: false, status: 400, error: q.reason };
    if (running >= maxConcurrent) {
      return {
        ok: false,
        status: 503,
        error: "Busy with other checks, so you were not charged. Try again shortly.",
      };
    }
    running += 1;
    const checkId = newId();
    try {
      const done = await opts.run({ checkId, kind, details, price: q.price });
      return {
        ok: true,
        sale: { checkId, kind, price: q.price, resultHash: done.resultHash, report: done.report },
      };
    } catch (err) {
      console.error(`sale ${checkId}:`, err instanceof Error ? err.message : err);
      return {
        ok: false,
        status: 502,
        error: "The check didn't complete, so you were not charged.",
      };
    } finally {
      running -= 1;
    }
  };

  const server = new x402ResourceServer(opts.facilitator).register(
    network,
    new ExactHederaScheme({ defaultAssets: { [network]: { asset: opts.usdc, decimals: 6 } } }),
  );

  server.onAfterSettle(async (ctx) => {
    if (!opts.onSold || !ctx.result.success) return;
    try {
      const transport = ctx.transportContext as { responseBody?: Buffer } | undefined;
      const body = JSON.parse(transport?.responseBody?.toString("utf8") ?? "null") as {
        checkId?: string;
        kind?: TaskKind;
      } | null;
      if (!body?.checkId || !body.kind) return;
      await opts.onSold({
        checkId: body.checkId,
        kind: body.kind,
        price: fromMicros(BigInt(ctx.requirements.amount)),
        payer: ctx.result.payer ?? "",
        tx: ctx.result.transaction,
      });
    } catch (err) {
      console.error("after-sale:", err instanceof Error ? err.message : err);
    }
  });

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, network, payTo: opts.payTo, asset: opts.usdc });
  });

  app.get("/v1/checks", (_req, res) => {
    res.json({
      network,
      asset: opts.usdc,
      payTo: opts.payTo,
      checks: [...opts.offers.values()].map((o) => ({
        kind: o.kind,
        by: o.role,
        about: o.about,
        /** Before any outside spend the details call for; quote for the exact price. */
        from: checkPrice(o.fee),
        buy: `POST /v1/checks/${o.kind}`,
        example: o.example,
      })),
    });
  });

  app.post("/v1/checks/quote", (req, res) => {
    const kind = String(req.body?.kind ?? "");
    const q = quote(kind as TaskKind, req.body?.details);
    if (!q.ok) return void res.status(400).json({ error: q.reason });
    res.json({ kind, price: q.price, asset: opts.usdc, network, buy: `POST /v1/checks/${kind}` });
  });

  // Details that can't be checked are turned away before any payment is asked for.
  app.post("/v1/checks/:kind", (req, res, next) => {
    const kind = String(req.params.kind);
    if (!KIND.test(kind)) return void res.status(404).json({ error: "no such check" });
    const q = quote(kind as TaskKind, req.body);
    if (!q.ok) return void res.status(400).json({ error: q.reason });
    next();
  });

  const routes = Object.fromEntries(
    [...opts.offers.values()].map((o) => [
      `POST /v1/checks/${o.kind}`,
      {
        accepts: {
          scheme: "exact",
          network,
          payTo: opts.payTo,
          price: (context: { adapter: { getBody?: () => unknown } }): AssetAmount => {
            const q = quote(o.kind, context.adapter.getBody?.());
            const price = q.ok ? q.price : checkPrice(o.fee);
            return { asset: opts.usdc, amount: toMicros(price).toString() };
          },
          maxTimeoutSeconds: 180,
        },
        description: `${o.role}: ${o.about}`,
        mimeType: "application/json",
      },
    ]),
  );

  app.use(
    paymentMiddleware(
      routes as Parameters<typeof paymentMiddleware>[0],
      server,
      undefined,
      undefined,
      opts.syncFacilitatorOnStart ?? true,
    ),
  );

  // Runs only once the payment is verified. Any error status cancels settlement: no charge.
  app.post("/v1/checks/:kind", async (req: Request, res: Response) => {
    const done = await perform(String(req.params.kind) as TaskKind, req.body);
    if (done.ok) return void res.json(done.sale);
    res.status(done.status).json({ error: done.error });
  });

  if (opts.mcp !== false) {
    mountMcp(app, {
      network,
      payTo: opts.payTo,
      usdc: opts.usdc,
      facilitator: opts.facilitator,
      offers: opts.offers,
      quote,
      perform,
      onSold: opts.onSold,
    });
  }

  return app;
}
