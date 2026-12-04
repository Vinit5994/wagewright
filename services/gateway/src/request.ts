import { z } from "zod";

/** What a caller sends: plain-text messages, like the model API's Messages endpoint. */
export const callBody = z.object({
  system: z.string().max(20_000).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(100_000),
      }),
    )
    .min(1)
    .max(50),
  max_tokens: z.number().int().positive().optional(),
});

export type CallBody = z.infer<typeof callBody>;

/** Every character the model will read, for the quote. */
export function inputChars(body: CallBody): number {
  return (body.system?.length ?? 0) + body.messages.reduce((n, m) => n + m.content.length, 0);
}

/** The caller's max_tokens, capped at the gateway's limit. */
export function maxTokensFor(body: CallBody, cap: number): number {
  return Math.min(body.max_tokens ?? cap, cap);
}

/** What the gateway returns for a paid call. */
export interface CallResult {
  model: string;
  text: string;
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
  /** USDC the caller paid for this call. */
  price: string;
}
