import express, { type Express, type Request, type Response } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import type { FacilitatorClient } from "@x402/core/server";
import type { AssetAmount, Network } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { quoteCall, type ModelPrices, type Quote } from "@wagewright/core";
import { ModelRefused, type CallModel } from "./model.js";
import { callBody, inputChars, maxTokensFor, type CallBody, type CallResult } from "./request.js";

export interface GatewayOptions {
  network: "testnet" | "mainnet";
  /** Hedera account that receives the USDC. */
  payTo: string;
  /** USDC token id on this network. */
  usdc: string;
  model: string;
  prices: ModelPrices;
  margin: number;
  maxTokens: number;
  facilitator: FacilitatorClient;
  callModel: CallModel;
  /** Called after a payment settles on Hedera. Errors are logged, never sent to the caller. */
  onPaid?: (paid: PaidCall) => Promise<void>;
  /** Skip the facilitator's /supported call at start (tests). */
  syncFacilitatorOnStart?: boolean;
}

/** One settled model call. */
export interface PaidCall {
  payer: string;
  tx: string;
  network: string;
  /** Atomic USDC units the caller paid. */
  amount: string;
  result: CallResult;
}

export const CALL_ROUTE = "/v1/messages";

/** Builds the gateway: free quote and health routes, and the paid model route. */
export function createGateway(opts: GatewayOptions): Express {
  const network = `hedera:${opts.network}` as Network;

  const quoteFor = (body: CallBody): Quote =>
    quoteCall(
      { inputChars: inputChars(body), maxTokens: maxTokensFor(body, opts.maxTokens) },
      opts.prices,
      opts.margin,
    );

  const server = new x402ResourceServer(opts.facilitator).register(
    network,
    new ExactHederaScheme({ defaultAssets: { [network]: { asset: opts.usdc, decimals: 6 } } }),
  );

  server.onAfterSettle(async (ctx) => {
    if (!opts.onPaid || !ctx.result.success) return;
    try {
      const transport = ctx.transportContext as { responseBody?: Buffer } | undefined;
      const result = JSON.parse(transport?.responseBody?.toString("utf8") ?? "null") as CallResult;
      if (!result?.usage) return;
      await opts.onPaid({
        payer: ctx.result.payer ?? "",
        tx: ctx.result.transaction,
        network: ctx.result.network,
        amount: ctx.requirements.amount,
        result,
      });
    } catch (err) {
      console.error("after-settle:", err instanceof Error ? err.message : err);
    }
  });

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "512kb" }));

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      network,
      payTo: opts.payTo,
      asset: opts.usdc,
      model: opts.model,
      pricesPerMTok: opts.prices,
      margin: opts.margin,
      maxTokens: opts.maxTokens,
    });
  });

  /** Free: what a call with this body would cost, in USDC. */
  app.post("/v1/quote", (req, res) => {
    const parsed = callBody.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues });
    const q = quoteFor(parsed.data);
    res.json({
      price: q.price,
      asset: opts.usdc,
      network,
      tokensIn: q.tokensIn,
      tokensOut: q.tokensOut,
    });
  });

  // A bad body is turned away before any payment is asked for.
  app.post(CALL_ROUTE, (req, res, next) => {
    const parsed = callBody.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues });
    req.body = parsed.data;
    next();
  });

  app.use(
    paymentMiddleware(
      {
        [`POST ${CALL_ROUTE}`]: {
          accepts: {
            scheme: "exact",
            network,
            payTo: opts.payTo,
            price: (context): AssetAmount => {
              const body = context.adapter.getBody?.() as CallBody;
              return { asset: opts.usdc, amount: quoteFor(body).priceMicros.toString() };
            },
            maxTimeoutSeconds: 120,
          },
          description: `One ${opts.model} call, priced at list price plus ${Math.round(opts.margin * 100)}%`,
          mimeType: "application/json",
        },
      },
      server,
      undefined,
      undefined,
      opts.syncFacilitatorOnStart ?? true,
    ),
  );

  // Runs only once the payment is verified. Any error status cancels settlement: no charge.
  app.post(CALL_ROUTE, async (req: Request, res: Response) => {
    const body = req.body as CallBody;
    const q = quoteFor(body);
    try {
      const answer = await opts.callModel(body, q.tokensOut);
      const result: CallResult = {
        model: answer.model,
        text: answer.text,
        stop_reason: answer.stopReason,
        usage: { input_tokens: answer.inputTokens, output_tokens: answer.outputTokens },
        price: q.price,
      };
      res.json(result);
    } catch (err) {
      if (err instanceof ModelRefused) return void res.status(422).json({ error: err.message });
      console.error("model call failed:", err instanceof Error ? err.message : err);
      res.status(502).json({ error: "The model call failed, so you were not charged" });
    }
  });

  return app;
}
