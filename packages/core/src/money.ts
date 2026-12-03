/** USDC has 6 decimals. Amounts travel as decimal strings and are computed in micro-units. */
export const USDC_DECIMALS = 6;

const AMOUNT_RE = /^\d+(\.\d{1,6})?$/;

export function isAmount(value: string): boolean {
  return AMOUNT_RE.test(value);
}

/** "1.5" -> 1_500_000n */
export function toMicros(amount: string): bigint {
  if (!isAmount(amount)) throw new Error(`Not a USDC amount: ${amount}`);
  const [whole, frac = ""] = amount.split(".");
  return BigInt(whole ?? "0") * 1_000_000n + BigInt(frac.padEnd(USDC_DECIMALS, "0"));
}

/** 1_500_000n -> "1.5" */
export function fromMicros(micros: bigint): string {
  const sign = micros < 0n ? "-" : "";
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}
