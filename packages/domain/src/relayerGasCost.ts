/** Minimal receipt fields for gas accounting (viem-compatible). */
export type GasReceiptLike = {
  gasUsed?: bigint;
  effectiveGasPrice?: bigint;
  /** OP-stack L1 fee component when present. */
  l1Fee?: bigint | null;
};

const WEI_PER_NATIVE = 10n ** 18n;

/** Total gas cost in wei for one transaction receipt. */
export function txGasCostWei(receipt: GasReceiptLike): bigint {
  const gasUsed = receipt.gasUsed ?? 0n;
  const price = receipt.effectiveGasPrice ?? 0n;
  const l1 = receipt.l1Fee ?? 0n;
  return gasUsed * price + l1;
}

export function sumGasCostWei(receipts: GasReceiptLike[]): bigint {
  let total = 0n;
  for (const r of receipts) {
    total += txGasCostWei(r);
  }
  return total;
}

/**
 * Convert wei spent on gas to USD_CREDIT debit amount string (negative).
 * @param usdPerNative — USD price of 1 whole native token (e.g. 2500 for ETH)
 */
export function weiToUsdCreditDebitAmount(wei: bigint, usdPerNative: string): string {
  if (wei <= 0n) return "0";
  const rate = Number(usdPerNative.trim());
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  const native = Number(wei) / Number(WEI_PER_NATIVE);
  const usd = native * rate;
  if (!Number.isFinite(usd) || usd <= 0) return "0";
  const s = usd.toFixed(8).replace(/\.?0+$/, "") || "0";
  return `-${s}`;
}

/** Apply buffer (basis points) to a USD estimate string for pre-check. */
export function applyUsdEstimateBuffer(usdEstimate: string, bufferBps: number): string {
  const n = Number(usdEstimate);
  if (!Number.isFinite(n) || n <= 0) return "0";
  const buffered = n * (1 + bufferBps / 10_000);
  return buffered.toFixed(8).replace(/\.?0+$/, "") || "0";
}

export function usdCreditBalanceCoversEstimate(balanceStr: string, estimateUsd: string): boolean {
  const bal = Number(balanceStr);
  const est = Number(estimateUsd);
  if (!Number.isFinite(bal) || !Number.isFinite(est)) return false;
  return bal >= est;
}
