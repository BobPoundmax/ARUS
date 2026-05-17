import {
  parseUsdRational,
  serializeUsdRational,
  simplifyRational,
  subUsd,
  zeroUsd,
  type UsdRational,
} from "./positionPerformance.js";

/** Default platform take: 1% of fee basis (100 bps). */
export const DEFAULT_PLATFORM_FEE_BPS = 100n;

/** Ignore fee drops smaller than this fraction of the previous watermark (100 bps = 1%). */
export const FEE_DROP_FRACTION_BPS = 100n;

export type FeeBillingSnapshot = {
  lastUncollectedUsd: UsdRational | null;
  lastSyncedAt: string | null;
};

export function platformFeeUsd(basis: UsdRational, rateBps: bigint = DEFAULT_PLATFORM_FEE_BPS): UsdRational {
  if (basis.num <= 0n) return zeroUsd();
  return scaleUsd(basis, rateBps, 10_000n);
}

/** True when on-chain uncollected fees dropped materially vs stored watermark (external collect). */
export function shouldTreatAsExternalCollect(prev: UsdRational, next: UsdRational): boolean {
  if (compareUsd(next, prev) >= 0) return false;
  const drop = subUsd(prev, next);
  const threshold = scaleUsd(prev, FEE_DROP_FRACTION_BPS, 10_000n);
  return compareUsd(drop, threshold) >= 0;
}

export function initialFeeBillingSnapshot(): FeeBillingSnapshot {
  return { lastUncollectedUsd: null, lastSyncedAt: null };
}

export function parseFeeBillingSnapshot(raw: unknown): FeeBillingSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  return {
    lastUncollectedUsd: parseUsdRational(o.lastUncollectedUsd),
    lastSyncedAt: typeof o.lastSyncedAt === "string" ? o.lastSyncedAt : null,
  };
}

export function serializeFeeBillingSnapshot(s: FeeBillingSnapshot): Record<string, unknown> {
  return {
    lastUncollectedUsd: s.lastUncollectedUsd ? serializeUsdRational(s.lastUncollectedUsd) : null,
    lastSyncedAt: s.lastSyncedAt,
  };
}

export function resetFeeBillingWatermark(syncedAt: string): FeeBillingSnapshot {
  return { lastUncollectedUsd: null, lastSyncedAt: syncedAt };
}

export function updateFeeBillingWatermark(
  snapshot: FeeBillingSnapshot,
  newUncollected: UsdRational | null,
  syncedAt: string,
): FeeBillingSnapshot {
  return {
    lastUncollectedUsd: newUncollected,
    lastSyncedAt: syncedAt,
  };
}

function compareUsd(a: UsdRational, b: UsdRational): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function scaleUsd(v: UsdRational, num: bigint, den: bigint): UsdRational {
  return simplifyRational({ num: v.num * num, den: v.den * den });
}
