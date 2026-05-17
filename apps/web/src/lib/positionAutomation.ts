export type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number | null;
  ticksBelowPrice: number | null;
  ticksAbovePrice: number | null;
  preMintSwapMode: "heuristic" | "exact";
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const enabled = typeof auto?.enabled === "boolean" ? auto.enabled : false;
  const parseIntField = (v: unknown): number | null => {
    if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
    if (typeof v === "string" && v.trim()) {
      const n = Number(v);
      return Number.isFinite(n) ? Math.trunc(n) : null;
    }
    return null;
  };
  const bufferTicks = parseIntField(auto?.bufferTicks);
  const ticksBelowPrice = parseIntField(auto?.ticksBelowPrice);
  const ticksAbovePrice = parseIntField(auto?.ticksAbovePrice);
  const preMintSwapMode =
    auto?.preMintSwapMode === "exact" || auto?.preMintSwapMode === "heuristic"
      ? auto.preMintSwapMode
      : "heuristic";
  return { enabled, bufferTicks, ticksBelowPrice, ticksAbovePrice, preMintSwapMode };
}
