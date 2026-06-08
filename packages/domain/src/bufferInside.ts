export const BUFFER_INSIDE_RANGE_FRACTION = 0.1;

export type BufferInsideSyncSnapshotLike = {
  tickLower: number | null;
  tickUpper: number | null;
  poolTick: number | null;
};

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Ticks from pool price outside the position range; 0 when in range; null when data missing. */
export function computeDistanceOutsideRange(sync: BufferInsideSyncSnapshotLike): number | null {
  const poolTick = asFiniteNumber(sync.poolTick);
  const tickLower = asFiniteNumber(sync.tickLower);
  const tickUpper = asFiniteNumber(sync.tickUpper);
  if (poolTick === null || tickLower === null || tickUpper === null) return null;
  if (poolTick < tickLower) return tickLower - poolTick;
  if (poolTick > tickUpper) return poolTick - tickUpper;
  return 0;
}

/** True when pool price is in the active rebalance buffer (matches status-dot orange rules). */
export function isPriceInRebalanceBuffer(
  sync: BufferInsideSyncSnapshotLike,
  bufferTicks: number,
  bufferInsideEnabled: boolean,
  autoRebalanceEnabled: boolean,
): boolean {
  if (!autoRebalanceEnabled || bufferTicks <= 0) return false;
  const poolTick = asFiniteNumber(sync.poolTick);
  const tickLower = asFiniteNumber(sync.tickLower);
  const tickUpper = asFiniteNumber(sync.tickUpper);
  if (poolTick === null || tickLower === null || tickUpper === null) return false;

  const inRange = poolTick >= tickLower && poolTick <= tickUpper;
  if (inRange) {
    if (!bufferInsideEnabled) return false;
    const distanceInside = computeDistanceInsideToBoundary(sync);
    return distanceInside !== null && distanceInside <= bufferTicks;
  }

  if (bufferInsideEnabled) return false;
  const distanceOutside = computeDistanceOutsideRange(sync);
  return distanceOutside !== null && distanceOutside > 0 && distanceOutside <= bufferTicks;
}

/** Distance from pool tick to nearest in-range boundary; null when outside range or missing data. */
export function computeDistanceInsideToBoundary(sync: BufferInsideSyncSnapshotLike): number | null {
  const poolTick = asFiniteNumber(sync.poolTick);
  const tickLower = asFiniteNumber(sync.tickLower);
  const tickUpper = asFiniteNumber(sync.tickUpper);
  if (poolTick === null || tickLower === null || tickUpper === null) return null;
  if (poolTick < tickLower || poolTick > tickUpper) return null;
  const toLower = poolTick - tickLower;
  const toUpper = tickUpper - poolTick;
  return Math.min(toLower, toUpper);
}

/** Max allowed inside-buffer ticks: 10% of configured range spread. */
export function maxBufferInsideTicks(ticksBelow: number, ticksAbove: number): number {
  const below = Math.max(0, Math.trunc(ticksBelow));
  const above = Math.max(0, Math.trunc(ticksAbove));
  return Math.floor((below + above) * BUFFER_INSIDE_RANGE_FRACTION);
}

/** Default inside-buffer ticks when enabling the feature (10% of range). */
export function defaultBufferInsideTicks(ticksBelow: number, ticksAbove: number): number {
  return maxBufferInsideTicks(ticksBelow, ticksAbove);
}

export function shouldTriggerInsideBuffer(
  enabled: boolean,
  bufferInsideTicks: number,
  sync: BufferInsideSyncSnapshotLike,
): boolean {
  if (!enabled || bufferInsideTicks <= 0) return false;
  const distanceInside = computeDistanceInsideToBoundary(sync);
  if (distanceInside === null) return false;
  return distanceInside <= bufferInsideTicks;
}

export type AutoRebalanceBufferClampInput = {
  bufferTicks: number;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
};

/** When inside-buffer mode is on, cap bufferTicks to 10% of configured range spread. */
export function clampAutoRebalanceBufferSettings(
  settings: AutoRebalanceBufferClampInput,
): AutoRebalanceBufferClampInput {
  if (!settings.bufferInsideEnabled) return settings;
  const max = maxBufferInsideTicks(settings.ticksBelowPrice, settings.ticksAbovePrice);
  return {
    ...settings,
    bufferTicks: Math.min(Math.max(0, Math.trunc(settings.bufferTicks)), max),
  };
}
