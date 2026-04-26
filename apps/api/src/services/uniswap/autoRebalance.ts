export type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
};

export type SyncSnapshotLike = {
  tickLower: number | null;
  tickUpper: number | null;
  poolTick: number | null;
  tickSpacing: number | null;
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

export function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  return {
    enabled: typeof auto?.enabled === "boolean" ? auto.enabled : false,
    bufferTicks: asNonNegativeInt(auto?.bufferTicks) ?? 0,
    ticksBelowPrice: asNonNegativeInt(auto?.ticksBelowPrice) ?? 0,
    ticksAbovePrice: asNonNegativeInt(auto?.ticksAbovePrice) ?? 0,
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

export function isAutoRebalanceConfigValid(auto: AutoRebalanceSettings): boolean {
  return auto.enabled && auto.ticksBelowPrice > 0 && auto.ticksAbovePrice > 0;
}

export function computeDistanceOutsideRange(sync: SyncSnapshotLike): number | null {
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return null;
  if (sync.poolTick < sync.tickLower) return sync.tickLower - sync.poolTick;
  if (sync.poolTick > sync.tickUpper) return sync.poolTick - sync.tickUpper;
  return 0;
}

export function shouldTriggerAutoRebalance(auto: AutoRebalanceSettings, sync: SyncSnapshotLike): boolean {
  if (!isAutoRebalanceConfigValid(auto)) return false;
  const distance = computeDistanceOutsideRange(sync);
  if (distance === null) return false;
  return distance >= auto.bufferTicks && distance > 0;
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
