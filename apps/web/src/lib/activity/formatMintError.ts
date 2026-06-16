/** Map API / on-chain mint pipeline errors to user-facing text. */
export function formatMintPipelineError(raw: string, t: (key: string) => string): string {
  if (raw.includes("STF") || raw.includes("swap_insufficient_spendable") || raw.includes("swap_insufficient_balance")) {
    return t("positions.new.swapInsufficientBalance");
  }
  if (raw.includes("tx_send_failed")) {
    const detail = raw.includes(":") ? raw.split(":").slice(1).join(":").trim() : raw;
    if (detail.includes("STF")) return t("positions.new.swapInsufficientBalance");
    return detail.length > 0 && detail.length < 200 ? detail : t("positions.new.mintTxFailed");
  }
  if (raw.includes("swap_quote_failed") || raw.includes("swap_quote_zero")) {
    return t("positions.new.swapQuoteFailed");
  }
  return raw.length > 280 ? `${raw.slice(0, 280)}…` : raw;
}
