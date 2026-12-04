import { facilitatorUrl, loadConfig, requireConfig } from "@wagewright/core";
import { hashscan, networkInfo } from "@wagewright/hedera";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { createGateway, type PaidCall } from "./app.js";
import { booksWriter } from "./books.js";
import { anthropicModel } from "./model.js";

// Model gateway: x402 in front of the model API. Every call is paid in USDC on
// Hedera before the answer comes back, and booked on the books topic.

const cfg = loadConfig();
const need = requireConfig(
  cfg,
  "GATEWAY_ID",
  "LLM_MODEL",
  "LLM_PRICE_IN_PER_MTOK",
  "LLM_PRICE_OUT_PER_MTOK",
);
const net = networkInfo(cfg);
const facilitator = facilitatorUrl(cfg);
const books = booksWriter(cfg);

const app = createGateway({
  network: cfg.HEDERA_NETWORK,
  payTo: need.GATEWAY_ID,
  usdc: cfg.USDC_TOKEN_ID,
  model: need.LLM_MODEL,
  prices: { inPerMTok: need.LLM_PRICE_IN_PER_MTOK, outPerMTok: need.LLM_PRICE_OUT_PER_MTOK },
  margin: cfg.GATEWAY_MARGIN,
  maxTokens: cfg.GATEWAY_MAX_TOKENS,
  facilitator: new HTTPFacilitatorClient({ url: facilitator }),
  callModel: anthropicModel(need.LLM_MODEL, cfg.LLM_API_KEY),
  onPaid: async (paid: PaidCall) => {
    console.log(
      `paid: ${paid.payer} paid for ${paid.result.usage.input_tokens}+${paid.result.usage.output_tokens} tokens, ` +
        `${hashscan.transaction(net, paid.tx)}`,
    );
    // Booking runs after the answer is sent, so the caller never waits on it.
    if (books) void books(paid).catch((err) => console.error("books:", err?.message ?? err));
  },
});

app.listen(cfg.GATEWAY_PORT, () => {
  console.log(`Model gateway on http://localhost:${cfg.GATEWAY_PORT} (${net.network})`);
  console.log(`  pays to ${need.GATEWAY_ID}  ${hashscan.account(net, need.GATEWAY_ID)}`);
  console.log(`  model from LLM_MODEL, margin ${Math.round(cfg.GATEWAY_MARGIN * 100)}%`);
  console.log(`  facilitator ${facilitator}`);
  console.log(books ? "  books: on" : "  books: off (GATEWAY_KEY or BOOKS_TOPIC_ID missing)");
});
