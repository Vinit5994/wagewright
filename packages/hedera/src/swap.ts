import {
  AccountAllowanceApproveTransaction,
  ContractExecuteTransaction,
  ContractId,
  type Client,
} from "@hiero-ledger/sdk";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import type { Signer } from "./client.js";
import { entityIdToEvmAddress, type Network, type NetworkInfo } from "./network.js";

/**
 * Buys HBAR with USDC on SaucerSwap V1 (RouterV3), so an agent can pay its own
 * Hedera fees. Ids from docs.saucerswap.finance/developers/contracts.
 */
export const SAUCERSWAP: Record<Network, { router: string; whbarToken: string }> = {
  testnet: { router: "0.0.19264", whbarToken: "0.0.15058" },
  mainnet: { router: "0.0.3045981", whbarToken: "0.0.1456986" },
};

const routerAbi = [
  {
    name: "getAmountsOut",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "path", type: "address[]" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    name: "swapExactTokensForETH",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
] as const;

async function mirrorJson<T>(net: NetworkInfo, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${net.mirrorNodeUrl}${path}`, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${path}: ${await res.text()}`);
  return (await res.json()) as T;
}

/** An account's or contract's EVM address as the mirror node reports it. */
async function evmOf(net: NetworkInfo, kind: "accounts" | "contracts", id: string): Promise<Hex> {
  const data = await mirrorJson<{ evm_address?: string }>(net, `/api/v1/${kind}/${id}`);
  return (data.evm_address as Hex | undefined) ?? entityIdToEvmAddress(id);
}

export interface SwapQuote {
  /** USDC in, micro-units. */
  usdcIn: bigint;
  /** HBAR out, tinybars. */
  tinybarsOut: bigint;
  path: Hex[];
  router: string;
  routerEvm: Hex;
}

/** What `usdcIn` buys on SaucerSwap now. Throws when there is no USDC/HBAR pool. */
export async function quoteUsdcForHbar(net: NetworkInfo, usdcIn: bigint): Promise<SwapQuote> {
  const ids = SAUCERSWAP[net.network];
  const routerEvm = await evmOf(net, "contracts", ids.router);
  const path = [entityIdToEvmAddress(net.usdcTokenId), entityIdToEvmAddress(ids.whbarToken)];
  const data = encodeFunctionData({
    abi: routerAbi,
    functionName: "getAmountsOut",
    args: [usdcIn, path],
  });
  const out = await mirrorJson<{ result: Hex }>(net, "/api/v1/contracts/call", {
    method: "POST",
    body: JSON.stringify({ data, to: routerEvm, block: "latest", estimate: false }),
  });
  const amounts = decodeFunctionResult({
    abi: routerAbi,
    functionName: "getAmountsOut",
    data: out.result,
  });
  const tinybarsOut = amounts.at(-1) ?? 0n;
  if (tinybarsOut <= 0n) throw new Error("SaucerSwap quoted no HBAR for this USDC");
  return { usdcIn, tinybarsOut, path, router: ids.router, routerEvm };
}

/**
 * Swaps exactly `quote.usdcIn` USDC for at least `minTinybars` HBAR, paid to the
 * agent's own account. Approves the router for that amount only, then swaps.
 * Returns the swap's transaction id.
 */
export async function swapUsdcForHbar(
  client: Client,
  net: NetworkInfo,
  agent: Signer,
  quote: SwapQuote,
  minTinybars: bigint,
): Promise<{ approveTx: string; swapTx: string }> {
  const approve = await new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(net.usdcTokenId, agent.accountId, quote.router, Number(quote.usdcIn))
    .freezeWith(client)
    .sign(agent.key);
  const approved = await approve.execute(client);
  await approved.getReceipt(client);

  const to = await evmOf(net, "accounts", agent.accountId);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
  const data = encodeFunctionData({
    abi: routerAbi,
    functionName: "swapExactTokensForETH",
    args: [quote.usdcIn, minTinybars, quote.path, to, deadline],
  });
  const swap = await new ContractExecuteTransaction()
    .setContractId(ContractId.fromString(quote.router))
    .setGas(1_500_000)
    .setFunctionParameters(Buffer.from(data.slice(2), "hex"))
    .setTransactionMemo("Wagewright gas: USDC for HBAR on SaucerSwap")
    .freezeWith(client)
    .sign(agent.key);
  const swapped = await swap.execute(client);
  await swapped.getReceipt(client);
  return {
    approveTx: approved.transactionId.toString(),
    swapTx: swapped.transactionId.toString(),
  };
}
