import { quoteCall, type ModelPrices, type TaskKind } from "@wagewright/core";

/**
 * What each specialist is asked to do. In M6 the main agent runs the specialist's
 * step itself as one paid model call through the gateway; M7 gives each specialist
 * its own tools and checks.
 */
const BRIEFS: Record<TaskKind, string> = {
  "ledger-audit":
    "You are the Ledger Auditor. Check the Hedera account described in the task against the rules given, and list each rule as met, not met or can't tell, with the evidence.",
  "x402-test":
    "You are the x402 Tester. Describe how to call and pay the x402 endpoint in the task, what a working response looks like, and what would make it fail.",
  "readme-review":
    "You are the README Reviewer. Check the README described in the task against a hackathon submission checklist: setup steps, architecture, demo link, license. List what is there and what is missing.",
  other: "Do the task described, briefly and concretely.",
};

/** The model call for a job: the specialist's brief and the task's own details. */
export function workRequest(
  kind: TaskKind,
  taskId: string,
  details: string | undefined,
  maxTokens: number,
) {
  return {
    system: BRIEFS[kind],
    messages: [
      {
        role: "user" as const,
        content: `Task ${taskId} (${kind}).\n\n${details ?? "No details were published for this task."}\n\nAnswer in under 200 words.`,
      },
    ],
    max_tokens: maxTokens,
  };
}

/** What a work request should cost through the gateway, before it is sent. */
export function estimateCall(
  body: ReturnType<typeof workRequest>,
  prices: ModelPrices,
  gatewayMargin: number,
): string {
  const chars = body.system.length + body.messages.reduce((n, m) => n + m.content.length, 0);
  return quoteCall({ inputChars: chars, maxTokens: body.max_tokens }, prices, gatewayMargin).price;
}
