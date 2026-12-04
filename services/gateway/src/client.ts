import { x402Client } from "@x402/core/client";
import type { Network } from "@x402/core/types";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import type { CallBody, CallResult } from "./request.js";

export interface PayingAgent {
  network: "testnet" | "mainnet";
  accountId: string;
  /** The agent's ECDSA private key, hex as stored in .env. */
  key: string;
}

/** A fetch that pays x402 prices in USDC from the agent's own Hedera account. */
export function payingFetch(agent: PayingAgent): typeof fetch {
  const network = `hedera:${agent.network}` as Network;
  const key = PrivateKey.fromStringECDSA(agent.key.replace(/^0x/, ""));
  const signer = createClientHederaSigner(agent.accountId, key, { network });
  // x402's default spend cap applies: no single payment over $1.
  const client = new x402Client().register(network, new ExactHederaScheme(signer));
  return wrapFetchWithPayment(fetch, client) as typeof fetch;
}

export interface Quoted {
  price: string;
  tokensIn: number;
  tokensOut: number;
}

export interface Answered {
  result: CallResult;
  /** The Hedera transaction that moved the USDC, when the gateway reports it. */
  tx?: string;
  payer?: string;
}

/** Asks the gateway what a call would cost. Free. */
export async function quote(gatewayUrl: string, body: CallBody): Promise<Quoted> {
  const res = await fetch(`${gatewayUrl}/v1/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Quote failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Quoted;
}

/** Makes one paid model call through the gateway. */
export async function ask(
  gatewayUrl: string,
  pay: typeof fetch,
  body: CallBody,
): Promise<Answered> {
  const res = await pay(`${gatewayUrl}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Gateway answered ${res.status}: ${detail.slice(0, 500)}`);
  }
  const result = (await res.json()) as CallResult;
  const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  if (!header) return { result };
  const settled = decodePaymentResponseHeader(header);
  return { result, tx: settled.transaction, payer: settled.payer };
}
