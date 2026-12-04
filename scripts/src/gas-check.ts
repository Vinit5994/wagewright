import { fromMicros, loadConfig, requireConfig, toMicros } from "@wagewright/core";
import {
  SAUCERSWAP,
  getAccountBalance,
  hashscan,
  makeClient,
  networkInfo,
  quoteUsdcForHbar,
  signer,
  swapUsdcForHbar,
  tokenBalanceMicros,
} from "@wagewright/hedera";

/**
 * Shows the main agent's HBAR and what its USDC buys on SaucerSwap, and with
 * --swap buys HBAR now (the same swap the agent makes on its own when HBAR runs low).
 *
 *   pnpm gas:check [--swap] [usdc]
 */

const args = process.argv.slice(2);
const doSwap = args.includes("--swap");
const amount = args.find((a) => /^\d+(\.\d{1,6})?$/.test(a));
const cfg = loadConfig();
const c = requireConfig(cfg, "MAIN_AGENT_ID", "MAIN_AGENT_KEY");
const net = networkInfo(cfg);
const me = signer(c.MAIN_AGENT_ID, c.MAIN_AGENT_KEY);
const usdcIn = toMicros(amount ?? cfg.AGENT_GAS_SWAP_USDC);
const hbar = (t: bigint | number) => (Number(t) / 1e8).toFixed(4);

async function main() {
  const before = await getAccountBalance(net, me.accountId);
  const usdc = await tokenBalanceMicros(net, me.accountId, cfg.USDC_TOKEN_ID);
  const ids = SAUCERSWAP[net.network];
  console.log(`Wagewright ${me.accountId} on ${net.network}`);
  console.log(
    `  HBAR ${hbar(before.hbarTinybars)} (tops up below ${cfg.AGENT_MIN_HBAR}), USDC ${fromMicros(usdc)}`,
  );
  console.log(
    `  SaucerSwap V1 router ${ids.router}, WHBAR ${ids.whbarToken}, USDC ${net.usdcTokenId}`,
  );

  let quote;
  try {
    quote = await quoteUsdcForHbar(net, usdcIn);
  } catch (err) {
    console.log(`\n  No quote: ${err instanceof Error ? err.message : String(err)}`);
    console.log(`  (SaucerSwap may have no pool for this USDC token on ${net.network}.)`);
    process.exit(1);
  }
  console.log(`  quote      ${fromMicros(usdcIn)} USDC -> ${hbar(quote.tinybarsOut)} HBAR`);
  if (!doSwap) return;

  const client = makeClient(net.network, me);
  const minOut = (quote.tinybarsOut * 9_700n) / 10_000n;
  const { approveTx, swapTx } = await swapUsdcForHbar(client, net, me, quote, minOut);
  client.close();
  console.log(`  approved   ${hashscan.transaction(net, approveTx)}`);
  console.log(`  swapped    ${hashscan.transaction(net, swapTx)}`);
  let after = before;
  for (let i = 0; i < 10 && after.hbarTinybars === before.hbarTinybars; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    after = await getAccountBalance(net, me.accountId);
  }
  const usdcAfter = await tokenBalanceMicros(net, me.accountId, cfg.USDC_TOKEN_ID);
  console.log(
    `  HBAR ${hbar(before.hbarTinybars)} -> ${hbar(after.hbarTinybars)}, USDC ${fromMicros(usdc)} -> ${fromMicros(usdcAfter)}`,
  );
  console.log(
    `\n  ${usdc - usdcAfter === usdcIn && after.hbarTinybars > before.hbarTinybars ? "PASS" : "CHECK"}: Wagewright bought its own gas`,
  );
}

await main();
