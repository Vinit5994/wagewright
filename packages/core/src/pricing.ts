import { fromMicros } from "./money.js";

/** Model list prices, in USD per million tokens. */
export interface ModelPrices {
  inPerMTok: number;
  outPerMTok: number;
}

export interface QuoteInput {
  /** Every character the model will read: system prompt plus messages. */
  inputChars: number;
  /** The most tokens the caller lets the model write. */
  maxTokens: number;
}

export interface Quote {
  /** Estimated input tokens (characters / 2, rounded up). */
  tokensIn: number;
  /** Output tokens charged for: the caller's max_tokens. */
  tokensOut: number;
  /** What the model provider charges for those tokens, in micro-USDC. */
  costMicros: bigint;
  /** What the caller pays, in micro-USDC: cost plus margin, rounded up. */
  priceMicros: bigint;
  /** Same price as a USDC amount like "0.0123". */
  price: string;
}

/**
 * Characters per token for the estimate. Newer tokenizers count about one token
 * per 2.5 characters of English, so 2 keeps the quote above the real input cost.
 */
export const CHARS_PER_TOKEN = 2;

/** Smallest price the gateway charges, so tiny calls still cover the facilitator's work. */
export const MIN_PRICE_MICROS = 100n;

/**
 * Price of one model call, quoted before the call. The exact scheme settles one
 * fixed amount, so the quote charges for the full max_tokens of output.
 */
export function quoteCall(input: QuoteInput, prices: ModelPrices, margin: number): Quote {
  if (!Number.isFinite(margin) || margin < 0) throw new Error(`Bad margin: ${margin}`);
  const tokensIn = Math.ceil(Math.max(0, input.inputChars) / CHARS_PER_TOKEN);
  const tokensOut = Math.max(1, Math.floor(input.maxTokens));
  // USD per million tokens equals micro-USD per token.
  const costMicros = BigInt(Math.ceil(tokensIn * prices.inPerMTok + tokensOut * prices.outPerMTok));
  const marked = BigInt(Math.ceil(Number(costMicros) * (1 + margin)));
  const priceMicros = marked < MIN_PRICE_MICROS ? MIN_PRICE_MICROS : marked;
  return { tokensIn, tokensOut, costMicros, priceMicros, price: fromMicros(priceMicros) };
}

/** What the call really cost at list price, from the provider's usage numbers. */
export function actualCostMicros(tokensIn: number, tokensOut: number, prices: ModelPrices): bigint {
  return BigInt(Math.ceil(tokensIn * prices.inPerMTok + tokensOut * prices.outPerMTok));
}
