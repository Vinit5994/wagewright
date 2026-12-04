import { checkEscrow, type MessageOf } from "@wagewright/core";
import {
  findTransactionByMemo,
  getTransaction,
  splitUsdc,
  type Client,
  type NetworkInfo,
  type Signer,
  type UsdcLeg,
} from "@wagewright/hedera";

export type EscrowCheck =
  | { status: "ok" }
  /** The mirror node hasn't shown the transfer yet. */
  | { status: "pending" }
  | { status: "bad"; reason: string };

/** Everything the board does with money, so tests can swap in a fake. */
export interface Treasury {
  verifyEscrow(task: MessageOf<"task.posted">): Promise<EscrowCheck>;
  /** A successful transfer already sent from escrow with this memo, if any. */
  findSent(memo: string): Promise<string | undefined>;
  /** Pays every leg from escrow in one transaction; returns its id. */
  pay(legs: UsdcLeg[], memo: string): Promise<string | undefined>;
}

/** The real treasury: the escrow account on Hedera, checked through the mirror node. */
export function hederaTreasury(opts: {
  net: NetworkInfo;
  client: Client;
  escrow: Signer;
  tokenId: string;
}): Treasury {
  const { net, client, escrow, tokenId } = opts;
  return {
    async verifyEscrow(task) {
      const tx = await getTransaction(net, task.escrowTx);
      if (!tx) return { status: "pending" };
      const reason = checkEscrow(tx, {
        poster: task.poster,
        escrow: escrow.accountId,
        tokenId,
        budget: task.budget,
      });
      return reason ? { status: "bad", reason } : { status: "ok" };
    },
    findSent: (memo) => findTransactionByMemo(net, escrow.accountId, memo),
    pay: (legs, memo) => splitUsdc(client, { tokenId, from: escrow, legs, memo }),
  };
}
