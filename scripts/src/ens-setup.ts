import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  http,
  parseEther,
  toHex,
  zeroAddress,
  zeroHash,
  type Abi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { labelhash } from "viem/ens";
import { sepolia } from "viem/chains";
import {
  FLEET,
  OUTSIDE_AGENTS_LABEL,
  loadConfig,
  reloadConfig,
  type Config,
} from "@wagewright/core";
import {
  EVM_CHAIN_ID,
  entityIdToEvmAddress,
  evmAddressOf,
  keyToEnv,
  newKey,
} from "@wagewright/hedera";
import { repoRoot, setEnv, envPath } from "./env.js";
import {
  ethRegistrarAbi,
  ethRegistryAbi,
  mockUsdcAbi,
  permissionedResolverAbi,
  userRegistryAbi,
  verifiableFactoryAbi,
} from "@wagewright/ens";
import {
  dnsEncode,
  evmCoinType,
  interopAddress,
  ownedAccountConsent,
  ownedAccountProof,
  ownedAccountsList,
  proxySalt,
  syncTextRecords,
} from "@wagewright/ens";
import {
  ALL_ROLES,
  ROLE_REGISTRAR,
  ROLE_UNREGISTER,
  SEPOLIA_CHAIN_ID,
  SEPOLIA_ENS,
  SUBNAME_OWNER_ROLES,
} from "@wagewright/ens";

/**
 * Gives every Wagewright agent an ENS name on Sepolia (ENSv2). Safe to run again.
 *
 *   wagewright.eth            main agent        resolver + subregistry
 *   auditor|x402|readme|gateway.wagewright.eth   one resolver each
 *   agents.wagewright.eth     subregistry for outside agents; the main agent may add and remove names
 *
 * Each name gets: its Hedera account's EVM address (coin type for chain 296), agent-context,
 * agent-endpoint[web] (if APP_URL is set), payment-preference (USDC on Hedera) and an
 * ENSIP-28 owned-account proof signed by the agent's own key. Each agent may edit only its
 * own agent-context; the owner key keeps everything else.
 */

const YEAR = 365n * 24n * 3600n;
const ROLE_SET_TEXT_KEY = "agent-context";

interface EnsState {
  network: "sepolia";
  parent: string;
  owner: Hex;
  registered?: boolean;
  resolvers: Record<string, Hex>;
  registries: Record<string, Hex>;
  subnames: Record<string, boolean>;
  records: Record<string, boolean>;
  grants: Record<string, boolean>;
}

const statePath = () => join(repoRoot(), "deployments", "ens-sepolia.json");

function loadState(parent: string, owner: Hex): EnsState {
  const path = statePath();
  if (existsSync(path)) {
    const s = JSON.parse(readFileSync(path, "utf8")) as EnsState;
    if (s.parent === parent && s.owner.toLowerCase() === owner.toLowerCase()) return s;
  }
  return {
    network: "sepolia",
    parent,
    owner,
    resolvers: {},
    registries: {},
    subnames: {},
    records: {},
    grants: {},
  };
}

function saveState(s: EnsState) {
  mkdirSync(join(repoRoot(), "deployments"), { recursive: true });
  writeFileSync(statePath(), JSON.stringify(s, null, 2) + "\n");
}

const etherscanTx = (hash: Hex) => `https://sepolia.etherscan.io/tx/${hash}`;

async function main() {
  envPath();
  let cfg: Config = loadConfig();

  if (!cfg.ENS_OWNER_KEY) {
    const key = newKey();
    setEnv({ ENS_OWNER_KEY: keyToEnv(key) });
    console.log("Made a new ENS owner key (saved in .env, never printed).");
    console.log(
      `\nFund this address with about 0.1 Sepolia ETH, then run again:\n  ${evmAddressOf(key)}`,
    );
    return;
  }
  cfg = reloadConfig();

  const members = FLEET.map((m) => {
    const id = (cfg as Record<string, unknown>)[`${m.envPrefix}_ID`] as string | undefined;
    const key = (cfg as Record<string, unknown>)[`${m.envPrefix}_KEY`] as string | undefined;
    if (!id || !key)
      throw new Error(`Run \`pnpm setup:hedera\` first (missing ${m.envPrefix}_ID).`);
    return { ...m, accountId: id, signer: privateKeyToAccount(key as Hex) };
  });

  const owner = privateKeyToAccount(cfg.ENS_OWNER_KEY as Hex);
  const transport = http(cfg.SEPOLIA_RPC_URL);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account: owner });

  const parent = `${cfg.ENS_LABEL}.eth`;
  const state = loadState(parent, owner.address);
  const hederaChain = EVM_CHAIN_ID[cfg.HEDERA_NETWORK];
  const usdcEvm = entityIdToEvmAddress(cfg.USDC_TOKEN_ID);

  const balance = await pub.getBalance({ address: owner.address });
  console.log(`ENS owner ${owner.address}: ${formatEther(balance)} Sepolia ETH`);
  if (balance < parseEther("0.02")) {
    console.log("Needs at least 0.02 Sepolia ETH. Fund it and run again.");
    process.exitCode = 1;
    return;
  }

  async function send(
    label: string,
    req: { address: Hex; abi: Abi; functionName: string; args: readonly unknown[] },
  ) {
    const { request } = await pub.simulateContract({ ...req, account: owner } as Parameters<
      typeof pub.simulateContract
    >[0]);
    const hash = await wallet.writeContract(request as Parameters<typeof wallet.writeContract>[0]);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} failed: ${etherscanTx(hash)}`);
    console.log(`  ${label.padEnd(44)} ${etherscanTx(hash)}`);
    return receipt;
  }

  /** Deploys a proxy through the VerifiableFactory and returns its address. */
  async function deployProxy(label: string, impl: Hex, salt: bigint, initData: Hex): Promise<Hex> {
    const { result, request } = await pub.simulateContract({
      address: SEPOLIA_ENS.verifiableFactory,
      abi: verifiableFactoryAbi,
      functionName: "deployProxy",
      args: [impl, salt, initData],
      account: owner,
    });
    const hash = await wallet.writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} failed: ${etherscanTx(hash)}`);
    console.log(`  ${label.padEnd(44)} ${etherscanTx(hash)}`);
    return result;
  }

  /** The record calls for one agent's name, run inside its resolver's initialize. */
  async function recordCalls(name: string, m: (typeof members)[number]): Promise<Hex[]> {
    const dns = dnsEncode(name);
    const evm = m.signer.address;
    const context = {
      name,
      role: m.role,
      summary: m.summary,
      kinds: m.kinds,
      ...(m.fee ? { fee: `${m.fee} USDC` } : {}),
      hedera: { network: cfg.HEDERA_NETWORK, account: m.accountId },
      ...(m.label === null
        ? {
            board: cfg.BOARD_TOPIC_ID,
            books: cfg.BOOKS_TOPIC_ID,
            registry: cfg.REGISTRY_TOPIC_ID,
            mode: "healthy",
          }
        : { team: parent }),
      pay: "USDC on Hedera, see payment-preference",
    };
    const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + YEAR;
    const consent = ownedAccountConsent({
      name,
      recordsChainId: SEPOLIA_CHAIN_ID,
      accountChainId: hederaChain,
      account: evm,
      expiresAt,
    });
    const signature = await m.signer.signTypedData(consent);

    const calls: Hex[] = [
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setAddress",
        args: [dns, evmCoinType(hederaChain), evm],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, ROLE_SET_TEXT_KEY, JSON.stringify(context)],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, "description", `${m.role}: ${m.summary}`],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setData",
        args: [dns, "payment-preference", interopAddress(hederaChain, usdcEvm)],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setData",
        args: [dns, `accounts[${hederaChain}]`, ownedAccountsList([evm])],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setData",
        args: [
          dns,
          `accounts[${hederaChain}][${evm.toLowerCase()}]`,
          ownedAccountProof(expiresAt, signature),
        ],
      }),
    ];
    if (cfg.APP_URL) {
      const page = m.label === null ? cfg.APP_URL : `${cfg.APP_URL}/agents/${m.label}`;
      calls.push(
        encodeFunctionData({
          abi: permissionedResolverAbi,
          functionName: "setText",
          args: [dns, "agent-endpoint[web]", page],
        }),
        encodeFunctionData({
          abi: permissionedResolverAbi,
          functionName: "setText",
          args: [dns, "url", page],
        }),
      );
    }
    return calls;
  }

  /** Deploys a name's own resolver with its records, and lets the agent edit its agent-context. */
  async function ensureResolver(name: string, m: (typeof members)[number]): Promise<Hex> {
    if (!state.resolvers[name]) {
      const init = encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "initialize",
        args: [[{ account: owner.address, roleBitmap: ALL_ROLES }], await recordCalls(name, m)],
      });
      state.resolvers[name] = await deployProxy(
        `resolver + records: ${name}`,
        SEPOLIA_ENS.permissionedResolverImpl,
        proxySalt("resolver", name),
        init,
      );
      state.records[name] = true;
      saveState(state);
    }
    const resolver = state.resolvers[name] as Hex;
    if (!state.grants[`text:${name}`]) {
      const setter = encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: ["0x", ROLE_SET_TEXT_KEY, ""],
      });
      await send(`${m.role} may edit its agent-context`, {
        address: resolver,
        abi: permissionedResolverAbi,
        functionName: "grantSetterRoles",
        args: [setter, m.signer.address],
      });
      state.grants[`text:${name}`] = true;
      saveState(state);
    }
    return resolver;
  }

  const main = members.find((m) => m.label === null);
  if (!main) throw new Error("Fleet has no main agent");

  // 1. Register the parent name (commit, wait, register), paid in Sepolia test USDC.
  if (!state.registered) {
    const s = await pub.readContract({
      address: SEPOLIA_ENS.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getState",
      args: [BigInt(labelhash(cfg.ENS_LABEL))],
    });
    if (s.status === 2 && s.latestOwner.toLowerCase() === owner.address.toLowerCase()) {
      console.log(`${parent} is already ours.`);
    } else {
      const available = await pub.readContract({
        address: SEPOLIA_ENS.ethRegistrar,
        abi: ethRegistrarAbi,
        functionName: "isAvailable",
        args: [cfg.ENS_LABEL],
      });
      if (!available)
        throw new Error(`${parent} is taken on Sepolia. Set ENS_LABEL in .env to another name.`);
      const [base, premium] = await pub.readContract({
        address: SEPOLIA_ENS.ethRegistrar,
        abi: ethRegistrarAbi,
        functionName: "getRegisterPrice",
        args: [cfg.ENS_LABEL, YEAR, SEPOLIA_ENS.mockUsdc],
      });
      const price = base + premium;
      console.log(`Registering ${parent} for 1 year: ${Number(price) / 1e6} test USDC`);
      await send("mint test USDC", {
        address: SEPOLIA_ENS.mockUsdc,
        abi: mockUsdcAbi,
        functionName: "mint",
        args: [owner.address, price],
      });
      await send("approve registrar", {
        address: SEPOLIA_ENS.mockUsdc,
        abi: mockUsdcAbi,
        functionName: "approve",
        args: [SEPOLIA_ENS.ethRegistrar, price],
      });
      const secret = toHex(randomBytes(32));
      const commitment = await pub.readContract({
        address: SEPOLIA_ENS.ethRegistrar,
        abi: ethRegistrarAbi,
        functionName: "makeCommitment",
        args: [cfg.ENS_LABEL, owner.address, secret, zeroAddress, zeroAddress, YEAR, zeroHash],
      });
      await send("commit", {
        address: SEPOLIA_ENS.ethRegistrar,
        abi: ethRegistrarAbi,
        functionName: "commit",
        args: [commitment],
      });
      console.log("  waiting 70 s for the commitment to age…");
      await new Promise((r) => setTimeout(r, 70_000));
      await send(`register ${parent}`, {
        address: SEPOLIA_ENS.ethRegistrar,
        abi: ethRegistrarAbi,
        functionName: "register",
        args: [
          cfg.ENS_LABEL,
          owner.address,
          secret,
          zeroAddress,
          zeroAddress,
          YEAR,
          SEPOLIA_ENS.mockUsdc,
          zeroHash,
        ],
      });
    }
    state.registered = true;
    saveState(state);
  }
  const parentId = BigInt(labelhash(cfg.ENS_LABEL));
  const parentExpiry = (
    await pub.readContract({
      address: SEPOLIA_ENS.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getState",
      args: [parentId],
    })
  ).expiry;

  // 2. The parent's resolver and records (the main agent's identity).
  const parentResolver = await ensureResolver(parent, main);
  const currentResolver = await pub.readContract({
    address: SEPOLIA_ENS.ethRegistry,
    abi: ethRegistryAbi,
    functionName: "getResolver",
    args: [cfg.ENS_LABEL],
  });
  if (currentResolver.toLowerCase() !== parentResolver.toLowerCase()) {
    await send(`point ${parent} at its resolver`, {
      address: SEPOLIA_ENS.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "setResolver",
      args: [parentId, parentResolver],
    });
  }

  // 3. A subregistry so the parent can have subnames.
  async function ensureRegistry(name: string): Promise<Hex> {
    if (!state.registries[name]) {
      const init = encodeFunctionData({
        abi: userRegistryAbi,
        functionName: "initialize",
        args: [[{ account: owner.address, roleBitmap: ALL_ROLES }]],
      });
      state.registries[name] = await deployProxy(
        `subregistry: ${name}`,
        SEPOLIA_ENS.userRegistryImpl,
        proxySalt("registry", name),
        init,
      );
      saveState(state);
    }
    return state.registries[name] as Hex;
  }
  const teamRegistry = await ensureRegistry(parent);
  const currentSub = await pub.readContract({
    address: SEPOLIA_ENS.ethRegistry,
    abi: ethRegistryAbi,
    functionName: "getSubregistry",
    args: [cfg.ENS_LABEL],
  });
  if (currentSub.toLowerCase() !== teamRegistry.toLowerCase()) {
    await send(`attach subregistry to ${parent}`, {
      address: SEPOLIA_ENS.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "setSubregistry",
      args: [parentId, teamRegistry],
    });
  }

  // 4. One subname per specialist and the gateway, each with its own resolver.
  for (const m of members) {
    if (m.label === null) continue;
    const name = `${m.label}.${parent}`;
    const resolver = await ensureResolver(name, m);
    if (!state.subnames[name]) {
      await send(`create ${name}`, {
        address: teamRegistry,
        abi: userRegistryAbi,
        functionName: "register",
        args: [m.label, owner.address, zeroAddress, resolver, SUBNAME_OWNER_ROLES, parentExpiry],
      });
      state.subnames[name] = true;
      saveState(state);
    }
  }

  // 5. agents.<parent>: outside agents. The main agent may create and remove names here (spawn and prune).
  const outsideName = `${OUTSIDE_AGENTS_LABEL}.${parent}`;
  const outsideRegistry = await ensureRegistry(outsideName);
  if (!state.subnames[outsideName]) {
    await send(`create ${outsideName}`, {
      address: teamRegistry,
      abi: userRegistryAbi,
      functionName: "register",
      args: [
        OUTSIDE_AGENTS_LABEL,
        owner.address,
        outsideRegistry,
        parentResolver,
        SUBNAME_OWNER_ROLES,
        parentExpiry,
      ],
    });
    state.subnames[outsideName] = true;
    saveState(state);
  }
  if (!state.records[outsideName]) {
    await send(`describe ${outsideName}`, {
      address: parentResolver,
      abi: permissionedResolverAbi,
      functionName: "setText",
      args: [
        dnsEncode(outsideName),
        "description",
        `Outside agents listed on the ${parent} board. Names here are added and removed by ${parent}.`,
      ],
    });
    state.records[outsideName] = true;
    saveState(state);
  }
  const mainCanManage = await pub.readContract({
    address: outsideRegistry,
    abi: userRegistryAbi,
    functionName: "hasRootRoles",
    args: [ROLE_REGISTRAR | ROLE_UNREGISTER, main.signer.address],
  });
  if (!mainCanManage) {
    await send(`main agent may add and remove ${outsideName} names`, {
      address: outsideRegistry,
      abi: userRegistryAbi,
      functionName: "grantRootRoles",
      args: [ROLE_REGISTRAR | ROLE_UNREGISTER, main.signer.address],
    });
  }

  // 6. A little Sepolia ETH for each agent, so it can update its own agent-context later.
  for (const m of members) {
    const bal = await pub.getBalance({ address: m.signer.address });
    if (bal < parseEther("0.002")) {
      const hash = await wallet.sendTransaction({
        to: m.signer.address,
        value: parseEther("0.004"),
      });
      await pub.waitForTransactionReceipt({ hash });
      console.log(`  ${`gas money for ${m.role}`.padEnd(44)} ${etherscanTx(hash)}`);
    }
  }

  // 7. How to reach and hire each agent, kept current on every run: the main agent's
  //    paid checks (HTTP and MCP), the gateway's model calls, kinds and prices.
  const https = (url: string | undefined) =>
    url && url.startsWith("https://") ? url.replace(/\/+$/, "") : undefined;
  const sales = https(cfg.AGENT_SALES_URL);
  const gateway = https(cfg.GATEWAY_PUBLIC_URL);
  for (const m of members) {
    const name = m.label === null ? parent : `${m.label}.${parent}`;
    const records: Record<string, string> = { "agent-kinds": m.kinds.join(",") };
    if (m.label === null) {
      records["agent-hire"] = "auction";
      if (sales) {
        records["agent-endpoint[http]"] = `${sales}/v1/checks`;
        records["agent-endpoint[mcp]"] = `${sales}/mcp`;
      }
    } else if (m.envPrefix === "GATEWAY") {
      records["agent-hire"] = "x402, per call";
      if (gateway) records["agent-endpoint[http]"] = `${gateway}/v1/messages`;
    } else {
      records["agent-hire"] = `through ${parent}`;
      if (m.fee) records["agent-price"] = `${m.fee} USDC`;
    }
    await syncTextRecords({
      pub,
      wallet,
      resolver: state.resolvers[name] as Hex,
      name,
      records,
      log: (line) => console.log(line),
    });
  }

  // 8. Read everything back through the Universal Resolver, as any app would.
  console.log("\nResolving through ENS:");
  const names = members.map((m) => ({
    m,
    name: m.label === null ? parent : `${m.label}.${parent}`,
  }));
  let ok = 0;
  for (const { m, name } of names) {
    const addr = await pub.getEnsAddress({ name, coinType: evmCoinType(hederaChain) });
    const ctx = await pub.getEnsText({ name, key: ROLE_SET_TEXT_KEY });
    const good = addr?.toLowerCase() === m.signer.address.toLowerCase() && !!ctx;
    if (good) ok++;
    console.log(
      `  ${good ? "ok  " : "FAIL"} ${name.padEnd(28)} -> ${m.accountId} (${addr ?? "no address"})`,
    );
  }
  console.log(`\n${ok}/${names.length} names resolve.`);
  console.log(`Wrote deployments/ens-sepolia.json`);
  if (ok !== names.length) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
