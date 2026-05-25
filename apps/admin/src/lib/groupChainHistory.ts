import type { AdminPositionChainHistory, ChainHistorySegment } from "../types";

export function groupSegmentsClientSide(segments: ChainHistorySegment[]): AdminPositionChainHistory[] {
  const grouped = new Map<string, ChainHistorySegment[]>();

  for (const seg of segments) {
    const list = grouped.get(seg.positionId) ?? [];
    list.push(seg);
    grouped.set(seg.positionId, list);
  }

  const out: AdminPositionChainHistory[] = [];
  for (const [positionId, segs] of grouped) {
    const sortedSegs = [...segs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const first = sortedSegs[0]!;
    out.push({
      positionId,
      positionLabel: first.positionLabel,
      chainId: first.chainId,
      poolToken0: first.poolToken0,
      poolToken1: first.poolToken1,
      poolFee: first.poolFee,
      chainStartedAt: null,
      chainStartUsd: null,
      hasActiveSegment: sortedSegs.some((s) => s.isActive),
      performance: null,
      segments: sortedSegs,
    });
  }

  return out.sort((a, b) => {
    const aStart = a.segments[0]?.startedAt ?? "";
    const bStart = b.segments[0]?.startedAt ?? "";
    return bStart.localeCompare(aStart);
  });
}

export function parseAdminChainHistory(data: unknown): AdminPositionChainHistory[] {
  if (!data || typeof data !== "object") return [];
  const d = data as { positions?: unknown; segments?: unknown };
  if (Array.isArray(d.positions)) return d.positions as AdminPositionChainHistory[];
  if (Array.isArray(d.segments)) return groupSegmentsClientSide(d.segments as ChainHistorySegment[]);
  return [];
}
