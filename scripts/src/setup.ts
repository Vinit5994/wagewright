import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, reloadConfig, type Config } from "@wagewright/core";
import {
  accountIdForEvmAddress,
  associateTokens,
  createAccount,
  createTopic,
  evmAddressOf,
  getAccountBalance,
  hashscan,
  keyToEnv,
  makeClient,
  networkInfo,
  newKey,
  parseKey,
} from "@wagewright/hedera";
import { envPath, repoRoot, setEnv } from "./env.js";

/**
 * Creates everything Wagewright owns on Hedera. Safe to run again: it skips what exists.
 *
 * 1st run: makes an operator key and prints its address. Fund that address with test HBAR.
 * 2nd run: creates the accounts, associates USDC and creates the topics.
 */

type Prefix =
  | "MAIN_AGENT"
  | "GATEWAY"
  | "LEDGER_AUDITOR"
  | "X402_TESTER"
  | "README_REVIEWER"
  | "ESCROW"
  | "BOARD_FEE"
  | "DEMO_POSTER"
  | "DEMO_OUTSIDER";

const ROLES: { prefix: Prefix; name: string; hbar: number }[] = [
  { prefix: "MAIN_AGENT", name: "Wagewright main agent", hbar: 8 },
  { prefix: "GATEWAY", name: "Wagewright model gateway", hbar: 2 },
  { prefix: "LEDGER_AUDITOR", name: "Wagewright Ledger Auditor", hbar: 2 },
  { prefix: "X402_TESTER", name: "Wagewright x402 Tester", hbar: 2 },
  { prefix: "README_REVIEWER", name: "Wagewright README Reviewer", hbar: 2 },
  { prefix: "ESCROW", name: "Wagewright board escrow", hbar: 4 },
  { prefix: "BOARD_FEE", name: "Wagewright board fees", hbar: 1 },
  { prefix: "DEMO_POSTER", name: "Wagewright demo poster", hbar: 4 },
  { prefix: "DEMO_OUTSIDER", name: "Wagewright demo outside agent", hbar: 2 },
];

const NEEDED_HBAR = ROLES.reduce((s, r) => s + r.hbar, 0) + 5;

function get(cfg: Config, key: string): string | undefined {
  return (cfg as Record<string, unknown>)[key] as string | undefined;
}

async function main() {
  envPath();
  let cfg = loadConfig();
  const net = networkInfo(cfg);

  if (!cfg.HEDERA_OPERATOR_KEY) {
    const key = newKey();
    setEnv({ HEDERA_OPERATOR_KEY: keyToEnv(key) });
    console.log(`Made a new operator key (saved in .env, never printed).`);
    console.log(
      `\nFund this address with about ${NEEDED_HBAR + 10} test HBAR, then run setup again:`,
    );
    console.log(`  ${evmAddressOf(key)}`);
    return;
  }

  const opKey = parseKey(cfg.HEDERA_OPERATOR_KEY);
  if (!cfg.HEDERA_OPERATOR_ID) {
    const id = await accountIdForEvmAddress(net, evmAddressOf(opKey));
    if (!id) {
      console.log(`Not funded yet. Send test HBAR to ${evmAddressOf(opKey)} and run again.`);
      process.exitCode = 1;
      return;
    }
    setEnv({ HEDERA_OPERATOR_ID: id });
    cfg = reloadConfig();
  }
  const operatorId = cfg.HEDERA_OPERATOR_ID as string;
  const balance = await getAccountBalance(net, operatorId);
  console.log(`Operator ${operatorId}: ${balance.hbarTinybars / 1e8} HBAR`);

  const client = makeClient(net.network, { accountId: operatorId, key: opKey });
  try {
    for (const role of ROLES) {
      if (get(cfg, `${role.prefix}_ID`)) continue;
      const key = newKey();
      const account = await createAccount(client, {
        key,
        initialHbar: role.hbar,
        memo: role.name,
      });
      setEnv({ [`${role.prefix}_ID`]: account.accountId, [`${role.prefix}_KEY`]: keyToEnv(key) });
      await associateTokens(client, account, [net.usdcTokenId]);
      console.log(`  ${role.name}: ${account.accountId}`);
    }
    cfg = reloadConfig();

    const mainKey = parseKey(cfg.MAIN_AGENT_KEY as string);
    const gatewayKey = parseKey(cfg.GATEWAY_KEY as string);

    if (!cfg.BOARD_TOPIC_ID) {
      const id = await createTopic(client, {
        memo: "Wagewright board: tasks, sealed bids, awards, payouts",
      });
      setEnv({ BOARD_TOPIC_ID: id });
    }
    if (!cfg.REGISTRY_TOPIC_ID) {
      const id = await createTopic(client, { memo: "Wagewright registry: listed agents" });
      setEnv({ REGISTRY_TOPIC_ID: id });
    }
    if (!cfg.BOOKS_TOPIC_ID) {
      const id = await createTopic(client, {
        memo: "Wagewright books: income, costs and profit per job",
        writers: [mainKey.publicKey, gatewayKey.publicKey],
      });
      setEnv({ BOOKS_TOPIC_ID: id });
    }
    cfg = reloadConfig();
  } finally {
    client.close();
  }

  // Public ids only (no keys), committed so the README and app can link to them.
  const deployment = {
    network: net.network,
    usdcTokenId: net.usdcTokenId,
    accounts: Object.fromEntries(
      ROLES.map((r) => {
        const id = get(cfg, `${r.prefix}_ID`) as string;
        const evm = evmAddressOf(parseKey(get(cfg, `${r.prefix}_KEY`) as string));
        return [r.prefix.toLowerCase(), { id, evm, hashscan: hashscan.account(net, id) }];
      }),
    ),
    topics: {
      board: cfg.BOARD_TOPIC_ID,
      registry: cfg.REGISTRY_TOPIC_ID,
      books: cfg.BOOKS_TOPIC_ID,
    },
  };
  const dir = join(repoRoot(), "deployments");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${net.network}.json`), JSON.stringify(deployment, null, 2) + "\n");

  console.log("\nAccounts");
  for (const [role, a] of Object.entries(deployment.accounts)) {
    console.log(`  ${role.padEnd(16)} ${a.id.padEnd(12)} ${a.hashscan}`);
  }
  console.log("Topics");
  for (const [name, id] of Object.entries(deployment.topics)) {
    console.log(`  ${name.padEnd(16)} ${String(id).padEnd(12)} ${hashscan.topic(net, String(id))}`);
  }
  console.log(`\nWrote deployments/${net.network}.json`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
