import {
  AccountCreateTransaction,
  Hbar,
  PrivateKey,
  TokenAssociateTransaction,
  type Client,
} from "@hiero-ledger/sdk";

export interface NewAccount {
  accountId: string;
  key: PrivateKey;
}

/**
 * Creates an account whose key is also its EVM alias, so the same key
 * controls the Hedera account and the matching 0x address elsewhere.
 */
export async function createAccount(
  client: Client,
  opts: { key: PrivateKey; initialHbar: number; memo?: string },
): Promise<NewAccount> {
  const tx = new AccountCreateTransaction()
    .setECDSAKeyWithAlias(opts.key)
    .setInitialBalance(new Hbar(opts.initialHbar))
    .setAccountMemo(opts.memo ?? "");
  const receipt = await (await tx.execute(client)).getReceipt(client);
  if (!receipt.accountId) throw new Error("Account create returned no account id");
  return { accountId: receipt.accountId.toString(), key: opts.key };
}

/** Associates tokens (USDC) with an account so it can hold them. */
export async function associateTokens(
  client: Client,
  account: NewAccount,
  tokenIds: string[],
): Promise<string> {
  const tx = await new TokenAssociateTransaction()
    .setAccountId(account.accountId)
    .setTokenIds(tokenIds)
    .freezeWith(client)
    .sign(account.key);
  const response = await tx.execute(client);
  await response.getReceipt(client);
  return response.transactionId.toString();
}
