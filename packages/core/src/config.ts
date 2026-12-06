import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

const accountId = z.string().regex(/^\d+\.\d+\.\d+$/, "expected a Hedera id like 0.0.12345");

const optionalAccountId = z.preprocess((v) => (v === "" ? undefined : v), accountId.optional());

const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

export const configSchema = z.object({
  HEDERA_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  HEDERA_OPERATOR_ID: optionalAccountId,
  HEDERA_OPERATOR_KEY: optionalString,

  MAIN_AGENT_ID: optionalAccountId,
  MAIN_AGENT_KEY: optionalString,
  GATEWAY_ID: optionalAccountId,
  GATEWAY_KEY: optionalString,
  LEDGER_AUDITOR_ID: optionalAccountId,
  LEDGER_AUDITOR_KEY: optionalString,
  X402_TESTER_ID: optionalAccountId,
  X402_TESTER_KEY: optionalString,
  README_REVIEWER_ID: optionalAccountId,
  README_REVIEWER_KEY: optionalString,
  ESCROW_ID: optionalAccountId,
  ESCROW_KEY: optionalString,
  BOARD_FEE_ID: optionalAccountId,
  BOARD_FEE_KEY: optionalString,
  DEMO_POSTER_ID: optionalAccountId,
  DEMO_POSTER_KEY: optionalString,
  /** Stands in for a listed outside agent in demos, so the board fee shows. */
  DEMO_OUTSIDER_ID: optionalAccountId,
  DEMO_OUTSIDER_KEY: optionalString,

  BOARD_TOPIC_ID: optionalAccountId,
  REGISTRY_TOPIC_ID: optionalAccountId,
  BOOKS_TOPIC_ID: optionalAccountId,

  USDC_TOKEN_ID: accountId.default("0.0.429274"),

  ENS_LABEL: z
    .string()
    .regex(/^[a-z0-9-]{3,40}$/)
    .default("wagewright"),
  ENS_OWNER_KEY: optionalString,
  SEPOLIA_RPC_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  APP_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /** WalletConnect (Reown) project id: lets visitors connect HashPack or another Hedera wallet. */
  WALLETCONNECT_PROJECT_ID: optionalString,
  /** Empty means the default for the network: x402.org on testnet, Blocky402 on mainnet. */
  X402_FACILITATOR_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),
  MIRROR_NODE_URL: z.string().url().optional(),
  LLM_API_KEY: optionalString,
  LLM_MODEL: optionalString,
  LLM_PRICE_IN_PER_MTOK: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().optional(),
  ),
  LLM_PRICE_OUT_PER_MTOK: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().optional(),
  ),

  GATEWAY_PORT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(8402),
  ),
  GATEWAY_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  SPECIALISTS_PORT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(8403),
  ),
  SPECIALISTS_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /** Where the specialists listen. Localhost by default; 0.0.0.0 inside Docker's private network. */
  SPECIALISTS_HOST: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().default("127.0.0.1"),
  ),
  /** Where Wagewright sells checks over x402, with no auction. */
  AGENT_SALES_PORT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(8404),
  ),
  AGENT_SALES_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /** The gateway's public https address, written on gateway.<parent> in ENS by setup:ens. */
  GATEWAY_PUBLIC_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /**
   * The builder's own accounts (comma separated), such as a personal wallet used to
   * post test tasks. Money from them is booked as internal, never as outside revenue.
   */
  OWN_ACCOUNTS: z.preprocess(
    (v) =>
      v === "" || v === undefined
        ? []
        : String(v)
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
    z.array(z.string().regex(/^\d+\.\d+\.\d+$/, "a Hedera account id like 0.0.12345")),
  ),
  GATEWAY_MARGIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().max(5).default(0.2),
  ),
  GATEWAY_MAX_TOKENS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().max(16000).default(4096),
  ),
  /** USDC the main agent keeps back; at or below it, it stops bidding. */
  AGENT_RESERVE_USDC: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .default("1"),
  ),
  /** Below this much HBAR, the main agent buys more with USDC on SaucerSwap. */
  AGENT_MIN_HBAR: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().default(3),
  ),
  /** USDC the main agent spends per gas top-up. */
  AGENT_GAS_SWAP_USDC: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .default("0.5"),
  ),
  /**
   * Lets the main agent hire a listed agent whose endpoint is on this computer
   * (http://localhost), for the direct hire demo. Leave empty normally.
   */
  DIRECT_HIRE_LOCAL: z.preprocess(
    (v) => (v === "" || v === undefined ? false : v === "true" || v === "1"),
    z.boolean(),
  ),
  /** Pretend balance for trying the modes without moving money. Leave empty normally. */
  AGENT_BALANCE_OVERRIDE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .optional(),
  ),
});

export type Config = z.infer<typeof configSchema>;

/** Walks up from `start` to find the repo's .env file. */
function findEnvFile(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

let cached: Config | undefined;

/** Loads and validates config from the environment (and the nearest .env). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const envFile = findEnvFile(process.cwd());
  if (envFile) loadDotenv({ path: envFile, quiet: true });
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}

const DEFAULT_FACILITATOR: Record<Config["HEDERA_NETWORK"], string> = {
  // Blocky402 settles on Hedera mainnet only; the x402.org facilitator covers testnet.
  testnet: "https://x402.org/facilitator",
  mainnet: "https://api.blocky402.com",
};

/** The x402 facilitator to use: X402_FACILITATOR_URL, or the default for the network. */
export function facilitatorUrl(cfg: Config): string {
  return cfg.X402_FACILITATOR_URL ?? DEFAULT_FACILITATOR[cfg.HEDERA_NETWORK];
}

/** Where agents reach the gateway: GATEWAY_URL, or localhost on GATEWAY_PORT. */
export function gatewayUrl(cfg: Config): string {
  return (cfg.GATEWAY_URL ?? `http://localhost:${cfg.GATEWAY_PORT}`).replace(/\/+$/, "");
}

/** Where buyers reach Wagewright's check sales: AGENT_SALES_URL, or localhost on AGENT_SALES_PORT. */
export function salesUrl(cfg: Config): string {
  return (cfg.AGENT_SALES_URL ?? `http://localhost:${cfg.AGENT_SALES_PORT}`).replace(/\/+$/, "");
}

/** Where the main agent reaches its specialists: SPECIALISTS_URL, or localhost on SPECIALISTS_PORT. */
export function specialistsUrl(cfg: Config): string {
  return (cfg.SPECIALISTS_URL ?? `http://localhost:${cfg.SPECIALISTS_PORT}`).replace(/\/+$/, "");
}

/** Throws a clear error when a value needed by this process is missing. */
export function requireConfig<K extends keyof Config>(
  cfg: Config,
  ...keys: K[]
): { [P in K]-?: NonNullable<Config[P]> } {
  const missing = keys.filter((k) => cfg[k] === undefined || cfg[k] === "");
  if (missing.length > 0) {
    throw new Error(`Missing in .env: ${missing.join(", ")}`);
  }
  return cfg as unknown as { [P in K]-?: NonNullable<Config[P]> };
}

/** Drops the cached config and reads it again (after a script writes to .env). */
export function reloadConfig(): Config {
  cached = undefined;
  return loadConfig();
}
