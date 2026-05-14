/** Parse ledger / API decimal string to a finite number, or null. */
export function parseUsdDecimalString(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Header: exactly two fractional digits (e.g. 1.01). */
export function formatUsdCreditHeader2dp(raw: string | null): string {
  const n = parseUsdDecimalString(raw);
  if (n === null) return "0.00";
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

/** Settings line: up to six fractional digits, trim trailing zeros. */
export function formatUsdCreditSettingsUpTo6dp(raw: string | null): string {
  const n = parseUsdDecimalString(raw);
  if (n === null) return "";
  let s = n.toFixed(6);
  if (s.includes(".")) {
    s = s.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  }
  return s;
}

/** Input string for top-up amount field from a numeric min/max bound. */
export function formatTopUpUsdInput(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "1";
  const rounded = Number(n.toFixed(8));
  return String(rounded);
}
