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
