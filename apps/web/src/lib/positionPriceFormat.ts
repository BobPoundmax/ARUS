/** Locale-aware formatting for human price strings from domain. */
export function formatPriceAmountString(valueStr: string, language: string): string {
  const n = Number(valueStr);
  if (!Number.isFinite(n)) return valueStr;
  const loc = language.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
  const abs = Math.abs(n);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 5 : 8;
  return new Intl.NumberFormat(loc, { maximumFractionDigits: maxFrac }).format(n);
}
