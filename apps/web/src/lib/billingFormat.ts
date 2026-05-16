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

/** Account credits balance: exactly eight fractional digits (e.g. 1.00000000). */
export function formatUsdCreditBalanceFixed8dp(raw: string | null | undefined): string {
  const fallback = "0.00000000";
  if (raw === null || raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;

  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(trimmed);
  if (match) {
    const [, sign, whole, frac = ""] = match;
    const frac8 = (frac + "00000000").slice(0, 8);
    return `${sign}${whole}.${frac8}`;
  }

  const n = parseUsdDecimalString(trimmed);
  if (n === null) return fallback;
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 8,
    maximumFractionDigits: 8,
  }).format(n);
}

/** Input string for top-up amount field from a numeric min/max bound. */
export function formatTopUpUsdInput(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "1";
  const rounded = Number(n.toFixed(8));
  return String(rounded);
}
