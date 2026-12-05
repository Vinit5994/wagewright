import { encodeAbiParameters, keccak256, pad, stringToBytes, toHex, type Hex } from "viem";
import { namehash } from "viem/ens";

/** DNS wire format of a name, which ENSv2 resolver setters take: "a.b.eth" -> 0x01 61 01 62 03 657468 00 */
export function dnsEncode(name: string): Hex {
  const parts = name.split(".").map((label) => {
    const bytes = stringToBytes(label);
    if (bytes.length === 0 || bytes.length > 63) throw new Error(`Bad label in ${name}`);
    return [bytes.length, ...bytes];
  });
  return toHex(new Uint8Array([...parts.flat(), 0]));
}

/** ENSIP-11 coin type for an EVM chain. 296 -> 2147483944 */
export function evmCoinType(chainId: number): bigint {
  return BigInt((0x80000000 | chainId) >>> 0);
}

/**
 * ERC-7930 interoperable address for an EVM chain:
 * version 0x0001 | chain type 0x0000 (eip155) | ref length | chain id (minimal big-endian) | addr length | address
 */
export function interopAddress(chainId: number, address?: Hex): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const addr = address ? address.slice(2).toLowerCase() : "";
  const refLen = (ref.length / 2).toString(16).padStart(2, "0");
  const addrLen = (addr.length / 2).toString(16).padStart(2, "0");
  return `0x00010000${refLen}${ref}${addrLen}${addr}`;
}

/** ENSIP-28 list of owned accounts on one chain: one 32-byte word per address. */
export function ownedAccountsList(accounts: Hex[]): Hex {
  return `0x${accounts.map((a) => pad(a, { size: 32 }).slice(2)).join("")}`;
}

/** EIP-712 typed data an account signs to consent to being listed under an ENS name (ENSIP-28). */
export function ownedAccountConsent(opts: {
  name: string;
  recordsChainId: number;
  accountChainId: number;
  account: Hex;
  expiresAt: bigint;
}) {
  return {
    domain: { name: "ENS Name Owned Accounts", version: "1", chainId: opts.recordsChainId },
    types: {
      Consent: [
        { name: "node", type: "bytes32" },
        { name: "accountChainId", type: "uint256" },
        { name: "account", type: "address" },
        { name: "expiresAt", type: "uint256" },
      ],
    },
    primaryType: "Consent" as const,
    message: {
      node: namehash(opts.name),
      accountChainId: BigInt(opts.accountChainId),
      account: opts.account,
      expiresAt: opts.expiresAt,
    },
  };
}

/** ENSIP-28 proof record value: abi.encode(uint256 expiresAt, bytes signature) */
export function ownedAccountProof(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
}

/** CREATE2 salt for our per-name proxies (resolvers and subregistries). */
export function proxySalt(kind: "resolver" | "registry", name: string): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
        [keccak256(stringToBytes(`Wagewright${kind}`)), namehash(name), 0n],
      ),
    ),
  );
}
