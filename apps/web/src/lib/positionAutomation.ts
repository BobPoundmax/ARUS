export type ReinvestSettings = {
  enabled: boolean;
  thresholdPct: number;
};

export type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number | null;
  bufferInsideEnabled: boolean;
  bufferInsideTicks: number | null;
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

export function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const enabled = typeof auto?.enabled === "boolean" ? auto.enabled : false;
  const bufferTicks = parseIntField(auto?.bufferTicks);
  const bufferInsideEnabled =
    typeof auto?.bufferInsideEnabled === "boolean" ? auto.bufferInsideEnabled : false;
  const bufferInsideTicks = parseIntField(auto?.bufferInsideTicks);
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
    bufferInsideTicks,
    ticksBelowPrice,
    ticksAbovePrice,
    preMintSwapMode,
    reinvest: parseReinvestField(auto?.reinvest),
  };
}
