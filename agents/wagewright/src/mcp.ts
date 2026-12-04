import type { Express, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createPaymentWrapper, x402ResourceServer, type MCPToolCallback } from "@x402/mcp";
import type { FacilitatorClient } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { fromMicros, toMicros, type TaskKind } from "@wagewright/core";
import { z } from "zod";
import type { Offer, Performed, Quote, Sold } from "./sales.js";
import { checkPrice } from "./sales.js";

/**
 * The same checks as the HTTP sales routes, sold as MCP tools over x402, so an
 * agent with an MCP client can find them, get a price and pay in one tool call.
 * Stateless Streamable HTTP at POST /mcp.
 *
 *   list_checks        free: what's for sale and at what price
 *   quote_check        free: the price for these details, or why it can't be done
 *   buy_readme_review  paid: { repo }
 *   buy_ledger_audit   paid: { account, days? }
 *   buy_x402_test      paid: { url, method?, body?, maxPrice? } (the endpoint's price, at most 0.01)
 *
 * A paid tool is priced up front, so the x402 test is priced for the most it may
 * pay the endpoint. Details that can't be checked are turned away before any
 * payment is asked for, and a check that fails returns an error, which is never
 * settled.
 */

/** Most a buy_x402_test call pays the endpoint it tests. */
export const MCP_X402_MAX_PRICE = "0.01";

export interface McpOptions {
  network: Network;
  payTo: string;
  usdc: string;
  facilitator: FacilitatorClient;
  offers: Map<TaskKind, Offer>;
  quote(kind: TaskKind, details: unknown): Quote;
  perform(kind: TaskKind, details: unknown): Promise<Performed>;
  onSold?(sold: Sold): Promise<void>;
}

interface PaidTool {
  name: string;
  kind: TaskKind;
  title: string;
  shape: z.ZodRawShape;
  /** The details sent to the specialist. */
  details(args: Record<string, unknown>): Record<string, unknown>;
  /** Outside spend the fixed price covers. */
  outside: string;
}

const TOOLS: PaidTool[] = [
  {
    name: "buy_readme_review",
    kind: "readme-review",
    title: "Review a GitHub README",
    shape: { repo: z.string().describe("A public GitHub repository, as owner/name") },
    details: (a) => ({ repo: a.repo }),
    outside: "0",
  },
  {
    name: "buy_ledger_audit",
    kind: "ledger-audit",
    title: "Audit a Hedera account",
    shape: {
      account: z.string().describe("A Hedera account id, as 0.0.x"),
      days: z.number().int().min(1).max(30).optional().describe("Days to look back (default 7)"),
    },
    details: (a) => ({ account: a.account, ...(a.days === undefined ? {} : { days: a.days }) }),
    outside: "0",
  },
  {
    name: "buy_x402_test",
    kind: "x402-test",
    title: "Test an x402 endpoint",
    shape: {
      url: z.string().describe("The x402 endpoint to call (https)"),
      method: z.enum(["GET", "POST"]).optional(),
      body: z.record(z.string(), z.unknown()).optional().describe("JSON body for a POST"),
      maxPrice: z
        .string()
        .optional()
        .describe(`Most to pay the endpoint, in USDC (at most ${MCP_X402_MAX_PRICE})`),
    },
    details: (a) => ({
      url: a.url,
      ...(a.method ? { method: a.method } : {}),
      ...(a.body ? { body: a.body } : {}),
      maxPrice: capped(a.maxPrice),
    }),
    outside: MCP_X402_MAX_PRICE,
  },
];

function capped(maxPrice: unknown): string {
  if (typeof maxPrice !== "string" || !/^\d+(\.\d{1,6})?$/.test(maxPrice)) {
    return MCP_X402_MAX_PRICE;
  }
  const m = toMicros(maxPrice);
  return m < toMicros(MCP_X402_MAX_PRICE) ? fromMicros(m) : MCP_X402_MAX_PRICE;
}

const text = (body: unknown, isError = false) => ({
  content: [{ type: "text" as const, text: JSON.stringify(body) }],
  ...(isError ? { isError: true } : {}),
});

/** The tools' price per offer. */
export function mcpPrices(offers: Map<TaskKind, Offer>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of TOOLS) {
    const offer = offers.get(t.kind);
    if (offer) out[t.name] = checkPrice(offer.fee, t.outside);
  }
  return out;
}

export function mountMcp(app: Express, opts: McpOptions): void {
  const prices = mcpPrices(opts.offers);
  const tools = TOOLS.filter((t) => prices[t.name]);
  /** The check each paid call ran, by its arguments object, for booking after settlement. */
  const ran = new WeakMap<object, string>();

  let paidTools: Promise<Map<string, MCPToolCallback<Record<string, unknown>>>> | undefined;
  const build = async () => {
    const resourceServer = new x402ResourceServer(opts.facilitator).register(
      opts.network,
      new ExactHederaScheme({
        defaultAssets: { [opts.network]: { asset: opts.usdc, decimals: 6 } },
      }),
    );
    await resourceServer.initialize();
    const out = new Map<string, MCPToolCallback<Record<string, unknown>>>();
    for (const t of tools) {
      const price = prices[t.name]!;
      const accepts = await resourceServer.buildPaymentRequirements({
        scheme: "exact",
        network: opts.network,
        payTo: opts.payTo,
        price: { asset: opts.usdc, amount: toMicros(price).toString() },
        maxTimeoutSeconds: 180,
      });
      const paid = createPaymentWrapper(resourceServer, {
        accepts,
        resource: {
          url: `mcp://tool/${t.name}`,
          description: `${opts.offers.get(t.kind)!.role}: ${t.title} (${price} USDC)`,
          mimeType: "application/json",
          serviceName: "Wagewright",
        },
        hooks: {
          onAfterSettlement: async (ctx) => {
            const checkId = ran.get(ctx.arguments as object);
            if (!checkId || !opts.onSold || !ctx.settlement.success) return;
            // Booking pays the specialist and posts to HCS; the buyer doesn't wait for it.
            void opts
              .onSold({
                checkId,
                kind: t.kind,
                price: fromMicros(BigInt(ctx.paymentRequirements.amount)),
                payer: ctx.settlement.payer ?? "",
                tx: ctx.settlement.transaction,
              })
              .catch((err) =>
                console.error("after-sale:", err instanceof Error ? err.message : err),
              );
          },
        },
      });
      out.set(
        t.name,
        paid(async (args) => {
          const done = await opts.perform(t.kind, t.details(args));
          if (!done.ok) return text({ error: done.error }, true);
          ran.set(args, done.sale.checkId);
          return text(done.sale);
        }),
      );
    }
    return out;
  };

  const server = async () => {
    paidTools ??= build().catch((err) => {
      paidTools = undefined;
      throw err;
    });
    const paid = await paidTools;
    const mcp = new McpServer({ name: "wagewright", version: "0.8.0" });

    mcp.registerTool(
      "list_checks",
      { title: "List Wagewright's checks", description: "What's for sale, at what price (USDC)." },
      async () =>
        text({
          network: opts.network,
          asset: opts.usdc,
          payTo: opts.payTo,
          tools: tools.map((t) => ({
            tool: t.name,
            by: opts.offers.get(t.kind)!.role,
            about: opts.offers.get(t.kind)!.about,
            price: prices[t.name],
          })),
        }),
    );

    mcp.registerTool(
      "quote_check",
      {
        title: "Quote a check",
        description: "Free. Says whether these details can be checked, and the price of the tool.",
        inputSchema: {
          tool: z.enum(tools.map((t) => t.name) as [string, ...string[]]),
          args: z.record(z.string(), z.unknown()),
        },
      },
      async ({ tool, args }) => {
        const t = tools.find((x) => x.name === tool)!;
        const q = opts.quote(t.kind, t.details(args));
        if (!q.ok) return text({ error: q.reason }, true);
        return text({ tool, price: prices[t.name], asset: opts.usdc, network: opts.network });
      },
    );

    for (const t of tools) {
      const call = paid.get(t.name)!;
      mcp.registerTool(
        t.name,
        {
          title: t.title,
          description: `${opts.offers.get(t.kind)!.about}. Paid over x402: ${prices[t.name]} USDC on Hedera.`,
          inputSchema: t.shape,
        },
        // Details that can't be checked are refused before any payment is asked for.
        async (args: Record<string, unknown>, extra: unknown) => {
          const q = opts.quote(t.kind, t.details(args));
          if (!q.ok) return text({ error: q.reason }, true);
          return call(args, extra);
        },
      );
    }
    return mcp;
  };

  app.post("/mcp", async (req: Request, res: Response) => {
    try {
      const mcp = await server();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("mcp:", err instanceof Error ? err.message : err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal error" },
          id: null,
        });
      }
    }
  });

  for (const method of ["get", "delete"] as const) {
    app[method]("/mcp", (_req, res) => {
      res.status(405).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed (stateless server)." },
        id: null,
      });
    });
  }
}
