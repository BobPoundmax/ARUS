import {
  clampAutoRebalanceBufferSettings,
  resolveSuggestedAutoRebalanceTicks,
} from "@arus/domain";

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

export type AutoRebalanceSettingsDraft = {
  bufferTicks: string;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: string;
  ticksAbovePrice: string;
  preMintSwapMode: "heuristic" | "exact";
  reinvestEnabled: boolean;
  reinvestThresholdPct: string;
};

export type ResolvedAutoRebalancePatch = {
  bufferTicks: number;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
  preMintSwapMode: "heuristic" | "exact";
  reinvestEnabled: boolean;
  reinvestThresholdPct: number;
};

export const EMPTY_SETTINGS_DRAFT: AutoRebalanceSettingsDraft = {
  bufferTicks: "",
  bufferInsideEnabled: false,
  ticksBelowPrice: "",
  ticksAbovePrice: "",
  preMintSwapMode: "heuristic",
  reinvestEnabled: false,
  reinvestThresholdPct: "1",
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

function parseNonNegativeDraftInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function parseThresholdDraftInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) return null;
  return parsed;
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

export function mergeSettingsDraft(
  prev: AutoRebalanceSettingsDraft | undefined,
  patch: Partial<AutoRebalanceSettingsDraft>,
): AutoRebalanceSettingsDraft {
  const base = prev ?? EMPTY_SETTINGS_DRAFT;
  return { ...base, ...patch };
}

export function buildSettingsDraftFromAutomation(automation: unknown): AutoRebalanceSettingsDraft {
  const auto = parseAutoRebalanceSettings(automation);
  const suggested = resolveSuggestedAutoRebalanceTicks(automation);
  return {
    bufferTicks: String(auto.bufferTicks ?? suggested.bufferTicks),
    bufferInsideEnabled: auto.bufferInsideEnabled,
    ticksBelowPrice: String(auto.ticksBelowPrice ?? suggested.ticksBelowPrice),
    ticksAbovePrice: String(auto.ticksAbovePrice ?? suggested.ticksAbovePrice),
    preMintSwapMode: auto.preMintSwapMode,
    reinvestEnabled: auto.reinvest.enabled,
    reinvestThresholdPct: String(auto.reinvest.thresholdPct),
  };
}

export function buildSettingsDraftFromResolved(resolved: ResolvedAutoRebalancePatch): AutoRebalanceSettingsDraft {
  return {
    bufferTicks: String(resolved.bufferTicks),
    bufferInsideEnabled: resolved.bufferInsideEnabled,
    ticksBelowPrice: String(resolved.ticksBelowPrice),
    ticksAbovePrice: String(resolved.ticksAbovePrice),
    preMintSwapMode: resolved.preMintSwapMode,
    reinvestEnabled: resolved.reinvestEnabled,
    reinvestThresholdPct: String(resolved.reinvestThresholdPct),
  };
}

export function resolveAutoRebalancePatch(
  automation: unknown,
  draft?: AutoRebalanceSettingsDraft | null,
): { ok: true; resolved: ResolvedAutoRebalancePatch; bufferWasClamped: boolean } | { ok: false } {
  const auto = parseAutoRebalanceSettings(automation);
  const suggested = resolveSuggestedAutoRebalanceTicks(automation);

  const rawBuffer =
    draft !== undefined && draft !== null
      ? parseNonNegativeDraftInt(draft.bufferTicks)
      : null;
  const rawTicksBelow =
    draft !== undefined && draft !== null
      ? parseNonNegativeDraftInt(draft.ticksBelowPrice)
      : null;
  const rawTicksAbove =
    draft !== undefined && draft !== null
      ? parseNonNegativeDraftInt(draft.ticksAbovePrice)
      : null;
  const rawReinvestThreshold =
    draft !== undefined && draft !== null
      ? parseThresholdDraftInt(draft.reinvestThresholdPct)
      : null;

  const ticksBelowPrice = rawTicksBelow ?? auto.ticksBelowPrice ?? suggested.ticksBelowPrice;
  const ticksAbovePrice = rawTicksAbove ?? auto.ticksAbovePrice ?? suggested.ticksAbovePrice;
  const bufferInsideEnabled =
    draft !== undefined && draft !== null ? draft.bufferInsideEnabled : auto.bufferInsideEnabled;
  const preMintSwapMode =
    draft !== undefined && draft !== null ? draft.preMintSwapMode : auto.preMintSwapMode;
  const reinvestEnabled =
    draft !== undefined && draft !== null ? draft.reinvestEnabled : auto.reinvest.enabled;
  const reinvestThresholdPct =
    rawReinvestThreshold ?? auto.reinvest.thresholdPct ?? 1;

  const unclampedBuffer = rawBuffer ?? auto.bufferTicks ?? suggested.bufferTicks;
  const clamped = clampAutoRebalanceBufferSettings({
    bufferTicks: unclampedBuffer,
    bufferInsideEnabled,
    ticksBelowPrice,
    ticksAbovePrice,
  });

  return {
    ok: true,
    resolved: {
      bufferTicks: clamped.bufferTicks,
      bufferInsideEnabled,
      ticksBelowPrice,
      ticksAbovePrice,
      preMintSwapMode,
      reinvestEnabled,
      reinvestThresholdPct,
    },
    bufferWasClamped: clamped.bufferTicks !== unclampedBuffer,
  };
}

export function parseAutomationSettingsDraft(
  bufferTicksRaw: string,
  reinvestThresholdRaw: string,
): { ok: true; bufferTicks: number; reinvestThresholdPct: number } | { ok: false } {
  const parsedBuffer = parseNonNegativeDraftInt(bufferTicksRaw);
  const parsedReinvestThreshold = parseThresholdDraftInt(reinvestThresholdRaw);
  if (parsedBuffer === null || parsedReinvestThreshold === null) {
    return { ok: false };
  }
  return {
    ok: true,
    bufferTicks: parsedBuffer,
    reinvestThresholdPct: parsedReinvestThreshold,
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
