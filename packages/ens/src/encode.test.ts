import assert from "node:assert/strict";
import { test } from "node:test";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import {
  dnsEncode,
  evmCoinType,
  interopAddress,
  ownedAccountConsent,
  ownedAccountsList,
} from "./encode.js";

test("dns encoding", () => {
  assert.equal(dnsEncode("a.b.eth"), "0x016101620365746800");
  assert.equal(dnsEncode("eth"), "0x0365746800");
});

test("ENSIP-11 coin types", () => {
  assert.equal(evmCoinType(296), 2147483944n);
  assert.equal(evmCoinType(295), 2147483943n);
});

test("ERC-7930 matches the ENSIP-25 example and the Hedera encodings", () => {
  assert.equal(
    interopAddress(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"),
    "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432",
  );
  assert.equal(
    interopAddress(296, "0x0000000000000000000000000000000000068cda"),
    "0x00010000020128140000000000000000000000000000000000068cda",
  );
  assert.equal(
    interopAddress(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e"),
    "0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e",
  );
  assert.equal(interopAddress(296), "0x0001000002012800");
});

test("owned accounts list is 32-byte words", () => {
  const list = ownedAccountsList([
    "0x0000000000000000000000000000000000000001",
    "0x00000000000000000000000000000000000000ff",
  ]);
  assert.equal(list.length, 2 + 128);
});

test("ENSIP-28 consent recovers to the account that signed it", async () => {
  const acct = privateKeyToAccount(generatePrivateKey());
  const data = ownedAccountConsent({
    name: "auditor.wagewright.eth",
    recordsChainId: 11155111,
    accountChainId: 296,
    account: acct.address,
    expiresAt: 1_800_000_000n,
  });
  const signature = await acct.signTypedData(data);
  assert.equal(await recoverTypedDataAddress({ ...data, signature }), acct.address);
});
