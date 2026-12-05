import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeMessage } from "@wagewright/core";
import { listingMessage, parseListing, profileOf } from "./listing";

const good = {
  account: "0.0.4242",
  name: "LinkCheck",
  summary: "Checks every link in a README",
  price: "0.05",
  endpoint: "",
};

test("a good listing becomes a valid agent.listed message", () => {
  const input = parseListing(good, ["other", "readme-review", "other", "bogus"]);
  assert.ok(!("error" in input));
  assert.equal(input.name, "linkcheck");
  assert.deepEqual(input.kinds, ["other", "readme-review"]);
  assert.deepEqual(profileOf(input), {
    name: "linkcheck",
    summary: "Checks every link in a README",
    kinds: ["other", "readme-review"],
    lowestPrice: "0.05",
  });
  const text = encodeMessage(listingMessage(input, "a".repeat(64)));
  assert.equal(JSON.parse(text).agent, "0.0.4242");
});

test("listings that can't be sent are refused before signing", () => {
  const bad = (patch: Partial<typeof good>, kinds = ["other"]) =>
    "error" in parseListing({ ...good, ...patch }, kinds);
  assert.ok(bad({ account: "" }), "no wallet");
  assert.ok(bad({ name: "-dash" }), "dash at the start");
  assert.ok(bad({ name: "wagewright" }), "reserved");
  assert.ok(bad({ price: "0" }), "zero price");
  assert.ok(bad({ summary: "short" }), "summary too short");
  assert.ok(bad({ endpoint: "http://plain" }), "not https");
  assert.ok(bad({}, ["bogus"]), "no real kind");
});
