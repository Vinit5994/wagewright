import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivateAddress, refuseUrl } from "./safe-fetch.js";

test("private, loopback and link-local addresses are refused", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.1",
    "172.20.0.1",
    "169.254.169.254",
    "::1",
    "fd00::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["1.1.1.1", "140.82.112.3", "2606:4700::1111"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test("only public https addresses, or ones on the allow list, may be fetched", async () => {
  assert.equal(await refuseUrl("http://1.1.1.1/x"), "only https addresses");
  assert.equal(await refuseUrl("https://127.0.0.1/x"), "not a public address");
  assert.equal(await refuseUrl("https://localhost:4021/x"), "not a public address");
  assert.equal(await refuseUrl("https://user:pw@1.1.1.1/"), "no credentials in the address");
  assert.equal(await refuseUrl("https://1.1.1.1/x"), undefined);
  assert.equal(
    await refuseUrl("http://localhost:4021/v1/messages", ["http://localhost:4021"]),
    undefined,
  );
});
