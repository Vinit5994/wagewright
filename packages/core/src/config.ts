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
  X402_FACILITATOR_URL: z.string().url().default("https://api.blocky402.com"),
  MIRROR_NODE_URL: z.string().url().optional(),
  LLM_API_KEY: optionalString,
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
