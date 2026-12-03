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
