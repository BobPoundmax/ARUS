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

export function formatSegmentDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}.${mm}.${yy}`;
}

export function resolvePrincipalGrowthPct(perf: PositionPerformanceDto): number | null {
  if (perf.principalGrowthPct != null) return perf.principalGrowthPct;
  return perf.ilPct ?? null;
}

export function performancePairText(perf: PositionPerformanceDto | null | undefined): {
  volumeText: string;
  feeText: string;
  principalGrowthPct: number | null;
} {
  if (!perf) {
    return { volumeText: "—", feeText: "—", principalGrowthPct: null };
  }
  if (!perf.hasUsd) {
    return { volumeText: "—", feeText: "—", principalGrowthPct: null };
  }
  const principalGrowthPct = resolvePrincipalGrowthPct(perf);
  return {
    volumeText: formatSignedPct(principalGrowthPct),
    feeText: formatSignedPct(perf.feePct),
    principalGrowthPct,
  };
}
