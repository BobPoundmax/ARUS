import type { ComputedPerformance } from "@arus/domain";

export type PositionPerformanceDto = ComputedPerformance;

export function formatSignedPct(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value).toFixed(digits);
  if (value < 0) return `-${abs}%`;
  return `+${abs}%`;
}

export function formatArpLabel(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "ARP —";
  return `ARP ${value.toFixed(digits)}%`;
}

export function formatChainArpLabel(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "";
  return `chain ARP ${value.toFixed(digits)}%`;
}

export function resolveHoldReturnPct(perf: PositionPerformanceDto): number | null {
  if (perf.holdReturnPct != null) return perf.holdReturnPct;
  if (perf.principalGrowthPct != null) return perf.principalGrowthPct;
  return perf.ilPct ?? null;
}

export function performancePairText(perf: PositionPerformanceDto | null | undefined): {
  volumeText: string;
  feeText: string;
  holdReturnPct: number | null;
} {
  if (!perf) {
    return { volumeText: "—", feeText: "—", holdReturnPct: null };
  }
  if (!perf.hasUsd) {
    return { volumeText: "—", feeText: "—", holdReturnPct: null };
  }
  const holdReturnPct = resolveHoldReturnPct(perf);
  return {
    volumeText: formatSignedPct(holdReturnPct),
    feeText: formatSignedPct(perf.feePct),
    holdReturnPct,
  };
}
