import {
  feesUncollectedUsdFromSync,
  pctFromUsdDelta,
  principalUsdFromSync,
  syncAmountsFromRecord,
  type TokenMeta,
} from "./positionPerformance.js";

export const DEFAULT_REINVEST_THRESHOLD_PCT = 1;

export type ReinvestSettings = {
  enabled: boolean;
  thresholdPct: number;
};

export type ReinvestTriggerInput = {
  autoRebalanceEnabled: boolean;
  reinvest: ReinvestSettings;
};

export type ReinvestSyncSnapshotLike = {
  tickLower: number | null;
  tickUpper: number | null;
  poolTick: number | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asThresholdPct(value: unknown): number {
  const parsed = asFiniteNumber(value);
  if (parsed === null) return DEFAULT_REINVEST_THRESHOLD_PCT;
  const intVal = Math.trunc(parsed);
  if (intVal < 1) return 1;
  if (intVal > 100) return 100;
  return intVal;
}

export function parseReinvestSettings(raw: unknown): ReinvestSettings {
  const reinvest = asRecord(raw);
  return {
    enabled: typeof reinvest?.enabled === "boolean" ? reinvest.enabled : false,
    thresholdPct: asThresholdPct(reinvest?.thresholdPct),
  };
}

export function computeDistanceOutsideRange(sync: ReinvestSyncSnapshotLike): number | null {
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return null;
  if (sync.poolTick < sync.tickLower) return sync.tickLower - sync.poolTick;
  if (sync.poolTick > sync.tickUpper) return sync.poolTick - sync.tickUpper;
  return 0;
}

export function reinvestPositionTicksFromSync(
  sync: ReinvestSyncSnapshotLike,
): { ticksBelow: number; ticksAbove: number } | null {
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return null;
  const ticksBelow = sync.poolTick - sync.tickLower;
  const ticksAbove = sync.tickUpper - sync.poolTick;
  if (ticksBelow < 0 || ticksAbove < 0) return null;
  return { ticksBelow, ticksAbove };
}

function bigintFromUnknown(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && v.trim().length > 0) {
    try {
      return BigInt(v.trim());
    } catch {
      return 0n;
    }
  }
  return 0n;
}

export function uncollectedFeeAmountsFromSyncSnapshot(
  syncSnapshot: Record<string, unknown>,
): { fee0: bigint; fee1: bigint } {
  const hasUncollected0 =
    syncSnapshot.uncollectedFees0 !== undefined && syncSnapshot.uncollectedFees0 !== null;
  const hasUncollected1 =
    syncSnapshot.uncollectedFees1 !== undefined && syncSnapshot.uncollectedFees1 !== null;
  return {
    fee0: hasUncollected0
      ? bigintFromUnknown(syncSnapshot.uncollectedFees0)
      : bigintFromUnknown(syncSnapshot.tokensOwed0),
    fee1: hasUncollected1
      ? bigintFromUnknown(syncSnapshot.uncollectedFees1)
      : bigintFromUnknown(syncSnapshot.tokensOwed1),
  };
}

/** True when uncollected fees USD / principal USD * 100 >= threshold. */
export function reinvestFeeThresholdMet(
  syncSnapshot: Record<string, unknown>,
  meta: TokenMeta,
  thresholdPct: number,
): boolean {
  const sync = syncAmountsFromRecord(syncSnapshot);
  const feesUsd = feesUncollectedUsdFromSync(sync, meta);
  const principalUsd = principalUsdFromSync(sync, meta);
  if (!feesUsd || feesUsd.num <= 0n || !principalUsd || principalUsd.num <= 0n) return false;
  const feePct = pctFromUsdDelta(feesUsd, principalUsd);
  return feePct !== null && feePct >= thresholdPct;
}

export function shouldTriggerReinvest(
  input: ReinvestTriggerInput,
  syncSnapshot: Record<string, unknown>,
  meta: TokenMeta,
): boolean {
  if (!input.autoRebalanceEnabled || !input.reinvest.enabled) return false;

  const syncLike: ReinvestSyncSnapshotLike = {
    tickLower: asFiniteNumber(syncSnapshot.tickLower),
    tickUpper: asFiniteNumber(syncSnapshot.tickUpper),
    poolTick: asFiniteNumber(syncSnapshot.poolTick),
  };
  const distance = computeDistanceOutsideRange(syncLike);
  if (distance === null || distance !== 0) return false;

  const liquidity = bigintFromUnknown(syncSnapshot.liquidity);
  if (liquidity <= 0n) return false;

  const { fee0, fee1 } = uncollectedFeeAmountsFromSyncSnapshot(syncSnapshot);
  if (fee0 <= 0n && fee1 <= 0n) return false;

  return reinvestFeeThresholdMet(syncSnapshot, meta, input.reinvest.thresholdPct);
}
