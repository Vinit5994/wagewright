import type { Config } from "@hashtender/core";

export type Network = Config["HEDERA_NETWORK"];

export interface NetworkInfo {
  network: Network;
  mirrorNodeUrl: string;
  hashscanUrl: string;
  usdcTokenId: string;
}

const MIRROR: Record<Network, string> = {
  testnet: "https://testnet.mirrornode.hedera.com",
  mainnet: "https://mainnet.mirrornode.hedera.com",
};

/** Network endpoints for the configured network. */
export function networkInfo(cfg: Config): NetworkInfo {
  return {
    network: cfg.HEDERA_NETWORK,
    mirrorNodeUrl: cfg.MIRROR_NODE_URL ?? MIRROR[cfg.HEDERA_NETWORK],
    hashscanUrl: `https://hashscan.io/${cfg.HEDERA_NETWORK}`,
    usdcTokenId: cfg.USDC_TOKEN_ID,
  };
}

/** HashScan links for accounts, topics and transactions. */
export const hashscan = {
  account: (net: NetworkInfo, id: string) => `${net.hashscanUrl}/account/${id}`,
  topic: (net: NetworkInfo, id: string) => `${net.hashscanUrl}/topic/${id}`,
  transaction: (net: NetworkInfo, id: string) =>
    `${net.hashscanUrl}/transaction/${id}`,
};
