import Anthropic from "@anthropic-ai/sdk";
import type { CallBody } from "./request.js";

export interface ModelAnswer {
  model: string;
  text: string;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** One model call. Throws ModelRefused when the model declines, so the caller is not charged. */
export type CallModel = (body: CallBody, maxTokens: number) => Promise<ModelAnswer>;

export class ModelRefused extends Error {}

/**
 * Calls the model through the Anthropic SDK. With no API key it falls back to the
 * SDK's own credential lookup, which includes `ant auth login`.
 */
export function anthropicModel(model: string, apiKey?: string): CallModel {
  const client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();
  return async (body, maxTokens) => {
    const res = await client.messages.create({
      model,
      max_tokens: maxTokens,
      ...(body.system ? { system: body.system } : {}),
      messages: body.messages,
    });
    if (res.stop_reason === "refusal") throw new ModelRefused("The model declined this request");
    const text = res.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    return {
      model: res.model,
      text,
      stopReason: res.stop_reason,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
    };
  };
}
