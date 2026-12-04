import { mirrorTxId, type MirrorTransaction } from "@wagewright/core";
import type { NetworkInfo } from "./network.js";

export interface TokenBalance {
  token_id: string;
  balance: number;
}

export interface AccountBalance {
  account: string;
  hbarTinybars: number;
  tokens: TokenBalance[];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${url}`);
  return (await res.json()) as T;
}

/** Reads an account's HBAR and token balances from the mirror node. */
export async function getAccountBalance(
  net: NetworkInfo,
  accountId: string,
): Promise<AccountBalance> {
  const data = await getJson<{
    account: string;
    balance: { balance: number; tokens: TokenBalance[] };
  }>(`${net.mirrorNodeUrl}/api/v1/accounts/${accountId}`);
  return {
    account: data.account,
    hbarTinybars: data.balance.balance,
    tokens: data.balance.tokens,
  };
}

/** Finds the account id behind an EVM address (e.g. one funded by the faucet). */
export async function accountIdForEvmAddress(
  net: NetworkInfo,
  evmAddress: string,
): Promise<string | undefined> {
  const res = await fetch(`${net.mirrorNodeUrl}/api/v1/accounts/${evmAddress}`, {
    headers: { accept: "application/json" },
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${evmAddress}`);
  const data = (await res.json()) as { account: string };
  return data.account;
}

/**
 * Reads a transaction from the mirror node by its SDK id ("0.0.5@1700000000.000000001").
 * Returns undefined while the mirror node hasn't seen it yet (404).
 */
export async function getTransaction(
  net: NetworkInfo,
  txId: string,
): Promise<MirrorTransaction | undefined> {
  const res = await fetch(`${net.mirrorNodeUrl}/api/v1/transactions/${mirrorTxId(txId)}`, {
    headers: { accept: "application/json" },
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Mirror node ${res.status} for transaction ${txId}`);
  const data = (await res.json()) as { transactions?: (MirrorTransaction & { nonce?: number })[] };
  // The first entry is the transaction itself; any others are children it caused.
  return data.transactions?.find((t) => !t.nonce) ?? data.transactions?.[0];
}

/** An account's balance of one token, in micro-units (0 if it holds none). */
export async function tokenBalanceMicros(
  net: NetworkInfo,
  accountId: string,
  tokenId: string,
): Promise<bigint> {
  const b = await getAccountBalance(net, accountId);
  return BigInt(b.tokens.find((t) => t.token_id === tokenId)?.balance ?? 0);
}

/** "0.0.5-1700000000-000000001" -> "0.0.5@1700000000.000000001", the SDK's form. */
export function sdkTxId(mirrorId: string): string {
  const [account, sec, nanos] = mirrorId.split("-");
  return `${account}@${sec}.${nanos}`;
}

/**
 * Finds a successful transaction with this exact memo among an account's recent
 * transactions (newest first). The board uses it so a restart never pays twice.
 */
export async function findTransactionByMemo(
  net: NetworkInfo,
  accountId: string,
  memo: string,
  limit = 100,
): Promise<string | undefined> {
  const data = await getJson<{
    transactions: { transaction_id: string; memo_base64: string; result: string }[];
  }>(`${net.mirrorNodeUrl}/api/v1/transactions?account.id=${accountId}&order=desc&limit=${limit}`);
  const match = data.transactions.find(
    (t) => t.result === "SUCCESS" && Buffer.from(t.memo_base64 ?? "", "base64").toString() === memo,
  );
  return match ? sdkTxId(match.transaction_id) : undefined;
}
