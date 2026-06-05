export type ReinvestSettings = {
  enabled: boolean;
  thresholdPct: number;
};

export type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number | null;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: number | null;
  ticksAbovePrice: number | null;
  preMintSwapMode: "heuristic" | "exact";
  reinvest: ReinvestSettings;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function parseIntField(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  return null;
}

function parseReinvestField(v: unknown): ReinvestSettings {
  const reinvest = asRecord(v);
  const n = parseIntField(reinvest?.thresholdPct);
  const thresholdPct = n === null || n < 1 ? 1 : n > 100 ? 100 : n;
  return {
    enabled: typeof reinvest?.enabled === "boolean" ? reinvest.enabled : false,
    thresholdPct,
  };
}

export function buildNextAutomation(
  automation: unknown,
  patch: Partial<{
    enabled: boolean;
    bufferTicks: number;
    bufferInsideEnabled: boolean;
    ticksBelowPrice: number;
    ticksAbovePrice: number;
    preMintSwapMode: "heuristic" | "exact";
    reinvestEnabled: boolean;
    reinvestThresholdPct: number;
  }>,
): Record<string, unknown> {
  const automationObj = asRecord(automation) ?? {};
  const prevAuto = asRecord(automationObj.autoRebalance) ?? {};
  const prevReinvest = asRecord(prevAuto.reinvest) ?? {};
  const nextAuto: Record<string, unknown> = { ...prevAuto };
  if (patch.enabled !== undefined) nextAuto.enabled = patch.enabled;
  if (patch.bufferTicks !== undefined) nextAuto.bufferTicks = patch.bufferTicks;
  if (patch.bufferInsideEnabled !== undefined) nextAuto.bufferInsideEnabled = patch.bufferInsideEnabled;
  if (patch.ticksBelowPrice !== undefined) nextAuto.ticksBelowPrice = patch.ticksBelowPrice;
  if (patch.ticksAbovePrice !== undefined) nextAuto.ticksAbovePrice = patch.ticksAbovePrice;
  if (patch.preMintSwapMode !== undefined) nextAuto.preMintSwapMode = patch.preMintSwapMode;
  if (patch.reinvestEnabled !== undefined || patch.reinvestThresholdPct !== undefined) {
    nextAuto.reinvest = {
      ...prevReinvest,
      ...(patch.reinvestEnabled !== undefined ? { enabled: patch.reinvestEnabled } : {}),
      ...(patch.reinvestThresholdPct !== undefined ? { thresholdPct: patch.reinvestThresholdPct } : {}),
    };
  }
  delete nextAuto.bufferInsideTicks;
  return {
    ...automationObj,
    autoRebalance: nextAuto,
  };
}

export function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const enabled = typeof auto?.enabled === "boolean" ? auto.enabled : false;
  const bufferTicks = parseIntField(auto?.bufferTicks);
  const bufferInsideEnabled =
    typeof auto?.bufferInsideEnabled === "boolean" ? auto.bufferInsideEnabled : false;
  const ticksBelowPrice = parseIntField(auto?.ticksBelowPrice);
  const ticksAbovePrice = parseIntField(auto?.ticksAbovePrice);
  const preMintSwapMode =
    auto?.preMintSwapMode === "exact" || auto?.preMintSwapMode === "heuristic"
      ? auto.preMintSwapMode
      : "heuristic";
  return {
    enabled,
    bufferTicks,
    bufferInsideEnabled,
    ticksBelowPrice,
    ticksAbovePrice,
    preMintSwapMode,
    reinvest: parseReinvestField(auto?.reinvest),
  };
}
