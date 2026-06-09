export function formatWeiToDecimal(wei: bigint, decimals: number): string {
  const neg = wei < 0n;
  let w = neg ? -wei : wei;
  const base = 10n ** BigInt(decimals);
  const whole = w / base;
  const frac = w % base;
  if (frac === 0n) return `${neg ? "-" : ""}${whole.toString()}`;
  let fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

export function parseDecimalToUsd(s: string): number | null {
  const trimmed = s.trim().replace(/,/g, ".");
  if (trimmed === "" || trimmed === ".") return null;
  if (trimmed.startsWith("-")) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
