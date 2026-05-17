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

export function performancePairText(perf: PositionPerformanceDto | null | undefined): {
  ilText: string;
  feeText: string;
} {
  if (!perf) {
    return { ilText: "—", feeText: "—" };
  }
  if (!perf.hasUsd) {
    return { ilText: "—", feeText: "—" };
  }
  return {
    ilText: formatSignedPct(perf.ilPct),
    feeText: formatSignedPct(perf.feePct),
  };
}
