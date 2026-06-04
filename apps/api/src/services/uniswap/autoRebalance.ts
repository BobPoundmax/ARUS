import {
  parseReinvestSettings,
  shouldTriggerInsideBuffer,
  type ReinvestSettings,
} from "@arus/domain";

export type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
  preMintSwapMode: "heuristic" | "exact";
  reinvest: ReinvestSettings;
};

export type SyncSnapshotLike = {
  tickLower: number | null;
  tickUpper: number | null;
  poolTick: number | null;
  tickSpacing: number | null;
};

export type RebalanceMintDesiredAmounts = {
  amount0Desired: bigint;
  amount1Desired: bigint;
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

function asNonNegativeInt(value: unknown): number | null {
  const parsed = asFiniteNumber(value);
  if (parsed === null) return null;
  const intVal = Math.trunc(parsed);
  return intVal >= 0 ? intVal : null;
}

function asBigIntOrZero(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      return BigInt(value.trim());
    } catch {
      return 0n;
    }
  }
  return 0n;
}

export function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const mode =
    auto?.preMintSwapMode === "exact" || auto?.preMintSwapMode === "heuristic"
      ? auto.preMintSwapMode
      : "heuristic";
  return {
    enabled: typeof auto?.enabled === "boolean" ? auto.enabled : false,
    bufferTicks: asNonNegativeInt(auto?.bufferTicks) ?? 0,
    bufferInsideEnabled:
      typeof auto?.bufferInsideEnabled === "boolean" ? auto.bufferInsideEnabled : false,
    ticksBelowPrice: asNonNegativeInt(auto?.ticksBelowPrice) ?? 0,
    ticksAbovePrice: asNonNegativeInt(auto?.ticksAbovePrice) ?? 0,
    preMintSwapMode: mode,
    reinvest: parseReinvestSettings(auto?.reinvest),
  };
}

export function parseSyncSnapshot(automation: unknown): SyncSnapshotLike {
  const automationObj = asRecord(automation);
  const sync = asRecord(automationObj?.syncSnapshot);
  return {
    tickLower: asFiniteNumber(sync?.tickLower),
    tickUpper: asFiniteNumber(sync?.tickUpper),
    poolTick: asFiniteNumber(sync?.poolTick),
    tickSpacing: asFiniteNumber(sync?.tickSpacing),
  };
}

/**
 * Build mint desired amounts for rebalance from the best available snapshot data:
 * principal (`amount0/1`) + fees (`uncollectedFees0/1`), with legacy fallback
 * to `tokensOwed0/1` when uncollected fee fields are absent.
 */
export function computeRebalanceMintDesiredAmounts(
  syncSnapshot: Record<string, unknown>,
): RebalanceMintDesiredAmounts {
  const principal0 = asBigIntOrZero(syncSnapshot.amount0);
  const principal1 = asBigIntOrZero(syncSnapshot.amount1);
  const hasUncollected0 = syncSnapshot.uncollectedFees0 !== undefined && syncSnapshot.uncollectedFees0 !== null;
  const hasUncollected1 = syncSnapshot.uncollectedFees1 !== undefined && syncSnapshot.uncollectedFees1 !== null;
  const fees0 = hasUncollected0
    ? asBigIntOrZero(syncSnapshot.uncollectedFees0)
    : asBigIntOrZero(syncSnapshot.tokensOwed0);
  const fees1 = hasUncollected1
    ? asBigIntOrZero(syncSnapshot.uncollectedFees1)
    : asBigIntOrZero(syncSnapshot.tokensOwed1);
  return {
    amount0Desired: principal0 + fees0,
    amount1Desired: principal1 + fees1,
  };
}

export function isAutoRebalanceConfigValid(auto: AutoRebalanceSettings): boolean {
  return auto.enabled && auto.ticksBelowPrice > 0 && auto.ticksAbovePrice > 0;
}

export function computeDistanceOutsideRange(sync: SyncSnapshotLike): number | null {
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return null;
  if (sync.poolTick < sync.tickLower) return sync.tickLower - sync.poolTick;
  if (sync.poolTick > sync.tickUpper) return sync.poolTick - sync.tickUpper;
  return 0;
}

/**
 * Auto-rebalance when price is outside range by at least `bufferTicks`, or (if enabled)
 * inside range but within `bufferTicks` of the nearest tick boundary.
 */
export function shouldTriggerAutoRebalance(auto: AutoRebalanceSettings, sync: SyncSnapshotLike): boolean {
  if (!isAutoRebalanceConfigValid(auto)) return false;
  const distanceOutside = computeDistanceOutsideRange(sync);
  if (distanceOutside === null) return false;
  if (auto.bufferInsideEnabled) {
    // Aggressive mode: rebalance as soon as price leaves the range at all,
    // or while still inside but within bufferTicks of the boundary.
    if (distanceOutside > 0) return true;
    return shouldTriggerInsideBuffer(true, auto.bufferTicks, sync);
  }
  // Default hysteresis: only rebalance once price is past the range by >= bufferTicks.
  return distanceOutside > 0 && distanceOutside >= auto.bufferTicks;
}

export function alignToTickSpacing(rawTick: number, tickSpacing: number): number {
  const spacing = Math.max(1, Math.trunc(tickSpacing));
  return Math.floor(rawTick / spacing) * spacing;
}

export function computeAutoRebalanceTickRange(
  sync: SyncSnapshotLike,
  auto: AutoRebalanceSettings,
): { tickLower: number; tickUpper: number } | null {
  if (!isAutoRebalanceConfigValid(auto)) return null;
  if (sync.poolTick === null || sync.tickSpacing === null || sync.tickSpacing <= 0) return null;
  const tickLower = alignToTickSpacing(sync.poolTick - auto.ticksBelowPrice, sync.tickSpacing);
  const tickUpper = alignToTickSpacing(sync.poolTick + auto.ticksAbovePrice, sync.tickSpacing);
  if (tickLower >= tickUpper) return null;
  return { tickLower, tickUpper };
}
