import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import type { Network } from "./network.js";

export interface Signer {
  accountId: string;
  key: PrivateKey;
}

/** All our keys are ECDSA (secp256k1), so every account also has an EVM address. */
export function parseKey(raw: string): PrivateKey {
  return PrivateKey.fromStringECDSA(raw.replace(/^0x/, ""));
}

export function signer(accountId: string, rawKey: string): Signer {
  return { accountId, key: parseKey(rawKey) };
}

/** A client that pays for transactions from `payer`. */
export function makeClient(network: Network, payer: Signer): Client {
  const client = network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(payer.accountId), payer.key);
  return client;
}

/** The 0x address this key controls, on Hedera's EVM and on any Ethereum chain. */
export function evmAddressOf(key: PrivateKey): `0x${string}` {
  return `0x${key.publicKey.toEvmAddress()}`;
}

export function newKey(): PrivateKey {
  return PrivateKey.generateECDSA();
}

/** Hex private key for .env, 0x-prefixed so viem can use the same key on Sepolia. */
export function keyToEnv(key: PrivateKey): string {
  return `0x${key.toStringRaw()}`;
}
