import type { Config } from "@wagewright/core";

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
  transaction: (net: NetworkInfo, id: string) => `${net.hashscanUrl}/transaction/${id}`,
};

/** Hedera's EVM chain ids: 296 testnet, 295 mainnet. */
export const EVM_CHAIN_ID: Record<Network, number> = { testnet: 296, mainnet: 295 };

/** EVM address of a Hedera entity id, e.g. a token: 0.0.429274 -> 0x...068cda */
export function entityIdToEvmAddress(id: string): `0x${string}` {
  const [shard, realm, num] = id.split(".").map((p) => BigInt(p));
  if (shard === undefined || realm === undefined || num === undefined) {
    throw new Error(`Not a Hedera id: ${id}`);
  }
  const hex =
    shard.toString(16).padStart(8, "0") +
    realm.toString(16).padStart(16, "0") +
    num.toString(16).padStart(16, "0");
  return `0x${hex}`;
}
