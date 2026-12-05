import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeFunctionData,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { labelhash } from "viem/ens";
import { accountIdForEvmAddress, type NetworkInfo } from "@wagewright/hedera";
import { repoRoot } from "./root.js";
import { permissionedResolverAbi, userRegistryAbi, verifiableFactoryAbi } from "./abis.js";
import { dnsEncode, evmCoinType, proxySalt } from "./encode.js";
import { ALL_ROLES, SEPOLIA_ENS, SUBNAME_OWNER_ROLES } from "./sepolia.js";

/** What an agent's ENS name says about it, read through the Universal Resolver. */
export interface ResolvedAgent {
  name: string;
  /** Its address on the Hedera EVM chain (coin type for chain 296 or 295). */
  evm: Hex;
  /** The Hedera account behind that address, which is where it gets paid. */
  account: string;
  context?: Record<string, unknown>;
}

/** Resolves an agent's ENS name to the Hedera account it should be paid at. */
export async function resolveAgent(
  pub: PublicClient,
  net: NetworkInfo,
  hederaChainId: number,
  name: string,
): Promise<ResolvedAgent> {
  const evm = await pub.getEnsAddress({ name, coinType: evmCoinType(hederaChainId) });
  if (!evm) throw new Error(`${name} has no Hedera address in ENS`);
  const account = await accountIdForEvmAddress(net, evm);
  if (!account) throw new Error(`${name} points at ${evm}, which isn't a Hedera account`);
  const text = await pub.getEnsText({ name, key: "agent-context" });
  let context: Record<string, unknown> | undefined;
  try {
    context = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  } catch {
    context = undefined;
  }
  return { name, evm, account, context };
}

interface State {
  resolvers: Record<string, Hex>;
  registries: Record<string, Hex>;
  subnames: Record<string, boolean>;
}

const statePath = () =>
  join(/*turbopackIgnore: true*/ repoRoot(), "deployments", "ens-sepolia.json");

function readState(): State & Record<string, unknown> {
  if (!existsSync(statePath())) throw new Error("Run `pnpm setup:ens` first.");
  return JSON.parse(readFileSync(statePath(), "utf8")) as State & Record<string, unknown>;
}

/**
 * Gives a listed outside agent a name under agents.<parent>, signed by the main
 * agent (which holds the registrar role there). The name's Hedera address is the
 * agent's own account, so anyone who hires it by name pays that account.
 * Safe to run again.
 */
export async function nameOutsideAgent(opts: {
  pub: PublicClient;
  wallet: WalletClient<Transport, Chain, Account>;
  parent: string;
  label: string;
  hederaChainId: number;
  evm: Hex;
  context: Record<string, unknown>;
  description: string;
  log: (line: string) => void;
}): Promise<string> {
  const { pub, wallet } = opts;
  const me = wallet.account;
  const outside = `agents.${opts.parent}`;
  const name = `${opts.label}.${outside}`;
  const state = readState();
  const registry = state.registries[outside];
  const teamRegistry = state.registries[opts.parent];
  if (!registry || !teamRegistry)
    throw new Error(`No ${outside} registry. Run \`pnpm setup:ens\`.`);

  const send = async (label: string, req: Parameters<typeof pub.simulateContract>[0]) => {
    const { request } = await pub.simulateContract({ ...req, account: me });
    const hash = await wallet.writeContract(request as Parameters<typeof wallet.writeContract>[0]);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} failed: ${hash}`);
    opts.log(`  ${label.padEnd(44)} https://sepolia.etherscan.io/tx/${hash}`);
  };

  if (!state.resolvers[name]) {
    const dns = dnsEncode(name);
    const calls = [
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setAddress",
        args: [dns, evmCoinType(opts.hederaChainId), opts.evm],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, "agent-context", JSON.stringify(opts.context)],
      }),
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, "description", opts.description],
      }),
    ];
    const init = encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "initialize",
      args: [[{ account: me.address, roleBitmap: ALL_ROLES }], calls],
    });
    const { result, request } = await pub.simulateContract({
      address: SEPOLIA_ENS.verifiableFactory,
      abi: verifiableFactoryAbi,
      functionName: "deployProxy",
      args: [SEPOLIA_ENS.permissionedResolverImpl, proxySalt("resolver", name), init],
      account: me,
    });
    const hash = await wallet.writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`resolver for ${name} failed: ${hash}`);
    opts.log(
      `  ${`resolver + records: ${name}`.padEnd(44)} https://sepolia.etherscan.io/tx/${hash}`,
    );
    const fresh = readState();
    fresh.resolvers[name] = result;
    writeFileSync(statePath(), JSON.stringify(fresh, null, 2) + "\n");
  }

  const live = await pub.readContract({
    address: registry,
    abi: userRegistryAbi,
    functionName: "getState",
    args: [BigInt(labelhash(opts.label))],
  });
  if (live.status !== 2) {
    const { expiry } = await pub.readContract({
      address: teamRegistry,
      abi: userRegistryAbi,
      functionName: "getState",
      args: [BigInt(labelhash("agents"))],
    });
    await send(`create ${name}`, {
      address: registry,
      abi: userRegistryAbi,
      functionName: "register",
      args: [
        opts.label,
        me.address,
        "0x0000000000000000000000000000000000000000",
        readState().resolvers[name]!,
        SUBNAME_OWNER_ROLES,
        expiry,
      ],
    });
  }
  const fresh = readState();
  fresh.subnames[name] = true;
  writeFileSync(statePath(), JSON.stringify(fresh, null, 2) + "\n");
  return name;
}
