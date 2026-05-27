import {
  principalUsdFromSync,
  syncAmountsFromRecord,
  usdRationalToNumber,
  type TokenMeta,
  type UsdRational,
} from "./positionPerformance.js";

export type SubscriptionTier = "free" | "club" | "unlimited";

export type PaidSubscriptionTier = "club" | "unlimited";

export const SUBSCRIPTION_PERIOD_DAYS = 31;

export type TierConfig = {
  feeBps: bigint;
  maxSlots: number | null;
  priceUsd: string | null;
};

export const TIER_CONFIG: Record<SubscriptionTier, TierConfig> = {
  free: { feeBps: 1000n, maxSlots: 1, priceUsd: null },
  club: { feeBps: 200n, maxSlots: 5, priceUsd: "1" },
  unlimited: { feeBps: 100n, maxSlots: null, priceUsd: "10" },
};

export const PAID_SUBSCRIPTION_TIERS: readonly PaidSubscriptionTier[] = ["club", "unlimited"];

export function parseSubscriptionTier(raw: unknown): SubscriptionTier | null {
  if (raw === "free" || raw === "club" || raw === "unlimited") return raw;
  return null;
}

export function tierRank(tier: SubscriptionTier): number {
  switch (tier) {
    case "free":
      return 0;
    case "club":
      return 1;
    case "unlimited":
      return 2;
  }
}

export function isDowngrade(from: SubscriptionTier, to: SubscriptionTier): boolean {
  return tierRank(to) < tierRank(from);
}

/** Price charged at renewal; free tier is zero. */
export function priceUsdForRenewalTier(tier: SubscriptionTier): string {
  if (tier === "free") return "0";
  return priceUsdForTier(tier);
}

export function maxSlotsForTier(tier: SubscriptionTier): number | null {
  return TIER_CONFIG[tier].maxSlots;
}

export function feeBpsForTier(tier: SubscriptionTier): bigint {
  return TIER_CONFIG[tier].feeBps;
}

export function priceUsdForTier(tier: PaidSubscriptionTier): string {
  const p = TIER_CONFIG[tier].priceUsd;
  if (!p) throw new Error(`tier_not_paid:${tier}`);
  return p;
}

export function isSlotLimitExceeded(enabledCount: number, tier: SubscriptionTier): boolean {
  const max = maxSlotsForTier(tier);
  if (max === null) return false;
  return enabledCount >= max;
}

/** Remaining whole days until expiry (ceil partial day). */
export function remainingSubscriptionDays(expiresAt: Date, now: Date = new Date()): number {
  const ms = expiresAt.getTime() - now.getTime();
  if (ms <= 0) return 0;
  return Math.ceil(ms / (24 * 60 * 60 * 1000));
}

/** Prorated refund: (remainingDays / periodDays) * paidUsd. */
export function proratedRefundUsd(
  paidUsd: string | number,
  expiresAt: Date,
  now: Date = new Date(),
  periodDays: number = SUBSCRIPTION_PERIOD_DAYS,
): number {
  const paid = typeof paidUsd === "string" ? Number(paidUsd) : paidUsd;
  if (!Number.isFinite(paid) || paid <= 0) return 0;
  const remaining = remainingSubscriptionDays(expiresAt, now);
  if (remaining <= 0 || periodDays <= 0) return 0;
  return (remaining / periodDays) * paid;
}

export function positionUsdFromSync(
  syncSnapshot: Record<string, unknown>,
  meta: TokenMeta,
): UsdRational | null {
  const sync = syncAmountsFromRecord(syncSnapshot);
  return principalUsdFromSync(sync, meta);
}

export function comparePositionVolume(
  aUsd: UsdRational | null,
  bUsd: UsdRational | null,
  aNftTokenId: string,
  bNftTokenId: string,
): number {
  const aNum = aUsd ? usdRationalToNumber(aUsd) : null;
  const bNum = bUsd ? usdRationalToNumber(bUsd) : null;
  if (aNum !== null && bNum !== null && aNum !== bNum) {
    return bNum - aNum;
  }
  if (aNum !== null && bNum === null) return -1;
  if (aNum === null && bNum !== null) return 1;
  try {
    const aNft = BigInt(aNftTokenId);
    const bNft = BigInt(bNftTokenId);
    if (aNft === bNft) return 0;
    return aNft > bNft ? -1 : 1;
  } catch {
    return bNftTokenId.localeCompare(aNftTokenId);
  }
}

export function subscriptionExpiresAtFromNow(now: Date = new Date()): Date {
  return new Date(now.getTime() + SUBSCRIPTION_PERIOD_DAYS * 24 * 60 * 60 * 1000);
}

export type SubscriptionPlanCatalogEntry = {
  tier: SubscriptionTier;
  feeBps: string;
  feePercent: string;
  maxSlots: number | null;
  priceUsd: string | null;
  periodDays: number;
};

export function subscriptionPlanCatalog(): SubscriptionPlanCatalogEntry[] {
  return (["free", "club", "unlimited"] as const).map((tier) => {
    const cfg = TIER_CONFIG[tier];
    const feePercent = (Number(cfg.feeBps) / 100).toFixed(cfg.feeBps % 100n === 0n ? 0 : 1);
    return {
      tier,
      feeBps: cfg.feeBps.toString(),
      feePercent,
      maxSlots: cfg.maxSlots,
      priceUsd: cfg.priceUsd,
      periodDays: SUBSCRIPTION_PERIOD_DAYS,
    };
  });
}
