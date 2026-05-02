export const AUTO_REBALANCE_FALLBACK_TICKS_BELOW = 300;
export const AUTO_REBALANCE_FALLBACK_TICKS_ABOVE = 300;
export const AUTO_REBALANCE_FALLBACK_BUFFER_TICKS = 50;

export type ArusMintAutoDefaults = {
  ticksBelowPrice: number;
  ticksAbovePrice: number;
  bufferTicks: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const t = Math.trunc(value);
    return t >= 0 ? t : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    const t = Math.trunc(parsed);
    return t >= 0 ? t : null;
  }
  return null;
}

/**
 * Reads persisted mint-time suggested auto-rebalance ticks from `automation.arusMintAutoDefaults`.
 */
export function parseArusMintAutoDefaults(automation: unknown): ArusMintAutoDefaults | null {
  const automationObj = asRecord(automation);
  const block = asRecord(automationObj?.arusMintAutoDefaults);
  if (!block) return null;
  const ticksBelowPrice = asNonNegativeInt(block.ticksBelowPrice);
  const ticksAbovePrice = asNonNegativeInt(block.ticksAbovePrice);
  const bufferTicks = asNonNegativeInt(block.bufferTicks);
  if (ticksBelowPrice === null || ticksAbovePrice === null || bufferTicks === null) return null;
  return { ticksBelowPrice, ticksAbovePrice, bufferTicks };
}

/**
 * Mint-derived defaults when present; otherwise 300 / 300 / 50 for imported or legacy positions.
 */
export function resolveSuggestedAutoRebalanceTicks(automation: unknown): ArusMintAutoDefaults {
  const parsed = parseArusMintAutoDefaults(automation);
  if (parsed) return parsed;
  return {
    ticksBelowPrice: AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
    ticksAbovePrice: AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
    bufferTicks: AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
  };
}
