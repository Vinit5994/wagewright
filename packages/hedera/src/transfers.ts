import { Hbar, TransferTransaction, type Client } from "@hiero-ledger/sdk";
import { toMicros } from "@wagewright/core";
import type { Signer } from "./client.js";

/** Sends USDC (decimal string, e.g. "1.25") and returns the transaction id. */
export async function transferUsdc(
  client: Client,
  opts: { tokenId: string; from: Signer; to: string; amount: string; memo?: string },
): Promise<string> {
  const micros = Number(toMicros(opts.amount));
  const tx = await new TransferTransaction()
    .addTokenTransfer(opts.tokenId, opts.from.accountId, -micros)
    .addTokenTransfer(opts.tokenId, opts.to, micros)
    .setTransactionMemo(opts.memo ?? "")
    .freezeWith(client)
    .sign(opts.from.key);
  const response = await tx.execute(client);
  await response.getReceipt(client);
  return response.transactionId.toString();
}

/** Sends HBAR and returns the transaction id. */
export async function transferHbar(
  client: Client,
  opts: { from: Signer; to: string; hbar: number; memo?: string },
): Promise<string> {
  const tx = await new TransferTransaction()
    .addHbarTransfer(opts.from.accountId, new Hbar(-opts.hbar))
    .addHbarTransfer(opts.to, new Hbar(opts.hbar))
    .setTransactionMemo(opts.memo ?? "")
    .freezeWith(client)
    .sign(opts.from.key);
  const response = await tx.execute(client);
  await response.getReceipt(client);
  return response.transactionId.toString();
}

export interface UsdcLeg {
  to: string;
  amount: string;
}

/**
 * Turns one payer's outgoing amounts into token transfer lines: zero amounts dropped,
 * repeat recipients merged, and the payer's debit equal to the sum. Throws on a
 * negative amount or a payment to the payer itself.
 */
export function splitLines(from: string, legs: UsdcLeg[]): { account: string; micros: bigint }[] {
  const credits = new Map<string, bigint>();
  for (const leg of legs) {
    const micros = toMicros(leg.amount);
    if (leg.to === from) throw new Error(`${from} can't pay itself`);
    if (micros === 0n) continue;
    credits.set(leg.to, (credits.get(leg.to) ?? 0n) + micros);
  }
  const total = [...credits.values()].reduce((a, b) => a + b, 0n);
  if (total === 0n) return [];
  return [
    { account: from, micros: -total },
    ...[...credits].map(([account, micros]) => ({ account, micros })),
  ];
}

/**
 * Pays several accounts USDC from one account in a single transaction, so they all
 * land or none do (the board uses it to pay a winner, its fee and the poster's change).
 * Returns the transaction id, or undefined when every amount is zero.
 */
export async function splitUsdc(
  client: Client,
  opts: { tokenId: string; from: Signer; legs: UsdcLeg[]; memo?: string },
): Promise<string | undefined> {
  const lines = splitLines(opts.from.accountId, opts.legs);
  if (lines.length === 0) return undefined;
  const tx = new TransferTransaction();
  for (const line of lines) tx.addTokenTransfer(opts.tokenId, line.account, Number(line.micros));
  const signed = await tx
    .setTransactionMemo(opts.memo ?? "")
    .freezeWith(client)
    .sign(opts.from.key);
  const response = await signed.execute(client);
  await response.getReceipt(client);
  return response.transactionId.toString();
}
