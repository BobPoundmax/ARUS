export function formatSlotsLabel(used: number, max: number | null): string {
  const safeUsed = Number.isFinite(used) && used >= 0 ? used : 0;
  if (max === null) return `${safeUsed}/∞`;
  return `${safeUsed}/${max}`;
}

export function formatFeePercent(feePercent: string | undefined, feeBps?: string): string {
  if (feePercent !== undefined && feePercent !== "") return feePercent;
  const n = Number(feeBps);
  if (!Number.isFinite(n)) return "0";
  const pct = n / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace(/\.0$/, "");
}

export type HeaderSubscriptionStats = {
  tier: string;
  maxSlots: number | null;
  slotsUsed: number;
  feePercent: string;
};
