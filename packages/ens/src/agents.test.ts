import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, type Hex } from "viem";
import { permissionedResolverAbi } from "./abis.js";
import { ENDPOINT_RECORD, listingRecords, syncTextRecords } from "./agents.js";

test("a listing becomes endpoint, kinds, price and hire records", () => {
  assert.deepEqual(
    listingRecords({
      kinds: ["other", "readme-review"],
      lowestPrice: "0.05",
      endpoint: "https://api.example.com/check",
      account: "0.0.700",
      appUrl: "https://wagewright.example/",
    }),
    {
      [ENDPOINT_RECORD]: "https://api.example.com/check",
      "agent-endpoint[web]": "https://wagewright.example/agents/0.0.700",
      url: "https://wagewright.example/agents/0.0.700",
      "agent-kinds": "other,readme-review",
      "agent-price": "0.05 USDC",
      "agent-hire": "direct",
    },
  );
  // No endpoint: it bids, and an old endpoint record is cleared.
  const bids = listingRecords({ kinds: ["other"], lowestPrice: "0.1", account: "0.0.7" });
  assert.equal(bids[ENDPOINT_RECORD], "");
  assert.equal(bids["agent-hire"], "auction");
});

test("only records that differ are rewritten, in one transaction", async () => {
  const onChain: Record<string, string> = { "agent-kinds": "other", "agent-price": "0.09 USDC" };
  let sent: Hex[] | undefined;
  const pub = {
    getEnsText: async ({ key }: { key: string }) => onChain[key] ?? null,
    simulateContract: async (req: { args: [Hex[]] }) => ({ request: req }),
    waitForTransactionReceipt: async () => ({ status: "success" }),
  };
  const wallet = {
    account: { address: "0x0000000000000000000000000000000000000001" },
    writeContract: async (req: { args: [Hex[]] }) => {
      sent = req.args[0];
      return "0xabc";
    },
  };
  const changed = await syncTextRecords({
    pub: pub as never,
    wallet: wallet as never,
    resolver: "0x0000000000000000000000000000000000000002",
    name: "linkcheck.agents.wagewright.eth",
    records: { "agent-kinds": "other", "agent-price": "0.05 USDC", [ENDPOINT_RECORD]: "" },
  });
  assert.deepEqual(changed, ["agent-price"]);
  const call = decodeFunctionData({ abi: permissionedResolverAbi, data: sent![0]! });
  assert.equal(call.functionName, "setText");
  assert.deepEqual(call.args?.slice(1), ["agent-price", "0.05 USDC"]);

  // Nothing to change: no transaction.
  sent = undefined;
  onChain["agent-price"] = "0.05 USDC";
  assert.deepEqual(
    await syncTextRecords({
      pub: pub as never,
      wallet: wallet as never,
      resolver: "0x0000000000000000000000000000000000000002",
      name: "linkcheck.agents.wagewright.eth",
      records: { "agent-kinds": "other", "agent-price": "0.05 USDC" },
    }),
    [],
  );
  assert.equal(sent, undefined);
});
