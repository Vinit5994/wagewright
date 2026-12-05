import {
  AccountId,
  Client,
  PrivateKey,
  TokenAssociateTransaction,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk";
import { encode, type BoardMessage } from "./protocol.js";

export type Network = "testnet" | "mainnet";

/**
 * Reads a private key as Hedera prints it: DER ("302e..." or "3030..."), or raw
 * hex with `keyType` saying whether it's ECDSA or ED25519.
 */
export function parseKey(raw: string, keyType: "ecdsa" | "ed25519" = "ecdsa"): PrivateKey {
  const hex = raw.trim().replace(/^0x/, "");
  if (/^30[0-9a-f]+$/i.test(hex) && hex.length > 64) return PrivateKey.fromStringDer(hex);
  return keyType === "ed25519"
    ? PrivateKey.fromStringED25519(hex)
    : PrivateKey.fromStringECDSA(hex);
}

/** A client that pays for everything from the agent's own account. */
export function agentClient(network: Network, account: string, key: PrivateKey): Client {
  const client = network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(account), key);
  return client;
}

/** Posts one message to a topic and waits for consensus. Returns the transaction id. */
export async function send(client: Client, topicId: string, msg: BoardMessage): Promise<string> {
  const res = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(encode(msg))
    .execute(client);
  await res.getReceipt(client);
  return res.transactionId.toString();
}

/** Lets the account hold a token (USDC), so the board can pay it. */
export async function associate(client: Client, account: string, tokenId: string): Promise<void> {
  const res = await new TokenAssociateTransaction()
    .setAccountId(account)
    .setTokenIds([tokenId])
    .execute(client);
  await res.getReceipt(client);
}
