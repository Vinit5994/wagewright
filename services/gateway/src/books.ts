import { FLEET, fromMicros, type Config } from "@wagewright/core";
import { makeClient, publish, signer } from "@wagewright/hedera";
import type { PaidCall } from "./app.js";

const HEDERA_ID = /^\d+\.\d+\.\d+$/;

/** Our own agents' accounts, so a paid call can be marked internal or external. */
export function fleetAccounts(cfg: Config): Set<string> {
  const ids = FLEET.map((m) => cfg[`${m.envPrefix}_ID`]).filter((id): id is string => !!id);
  return new Set(ids);
}

/** Posts each paid call to the books topic as `inference.paid`, signed by the gateway. */
export function booksWriter(cfg: Config) {
  const { GATEWAY_ID, GATEWAY_KEY, BOOKS_TOPIC_ID } = cfg;
  if (!GATEWAY_ID || !GATEWAY_KEY || !BOOKS_TOPIC_ID) return undefined;
  const client = makeClient(cfg.HEDERA_NETWORK, signer(GATEWAY_ID, GATEWAY_KEY));
  const ours = fleetAccounts(cfg);

  return async (paid: PaidCall): Promise<void> => {
    if (!HEDERA_ID.test(paid.payer)) {
      console.warn(`books: payer "${paid.payer}" is not a Hedera id, not booked`);
      return;
    }
    const posted = await publish(client, BOOKS_TOPIC_ID, {
      v: 1,
      type: "inference.paid",
      caller: paid.payer,
      model: paid.result.model.slice(0, 60),
      tokensIn: paid.result.usage.input_tokens,
      tokensOut: paid.result.usage.output_tokens,
      cost: fromMicros(BigInt(paid.amount)),
      tx: paid.tx,
      kind: ours.has(paid.payer) ? "internal" : "external",
    });
    console.log(`books: inference.paid #${posted.sequence} for ${paid.payer}`);
  };
}
