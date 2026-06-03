import { parseUsdRational, pctFromUsdDelta, subUsd, usdRationalToNumber } from "@arus/domain";
import type { ChainHistorySegment, PositionChainHistoryGroup } from "../types/chainHistory";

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

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  return new Date(d).toLocaleString();
}

export function formatUsdRational(raw: string | null | undefined): string {
  if (!raw) return "—";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "—";
  }
  const r = parseUsdRational(parsed);
  const n = usdRationalToNumber(r);
  if (n === null) return "—";
  return `$${n.toFixed(2)}`;
}

export function isRebalanceCloseReason(closeReason: string | null): boolean {
  return closeReason === "rebalance" || closeReason === "manual_rebalance";
}

export function segmentVolumePctAtClose(seg: ChainHistorySegment): number | null {
  if (!isRebalanceCloseReason(seg.closeReason)) return null;
  return seg.principalChangePctAtClose ?? seg.valueChangePctAtClose;
}

export function segmentFeePctAtClose(seg: ChainHistorySegment): number | null {
  if (!isRebalanceCloseReason(seg.closeReason)) return null;
  return seg.feeReturnPct;
}

export function segmentNetPctAtClose(seg: ChainHistorySegment): number | null {
  if (!isRebalanceCloseReason(seg.closeReason)) return null;
  return seg.netBalanceChangePctAtClose;
}

export function segmentValueChangePct(
  seg: ChainHistorySegment,
  performance: PositionChainHistoryGroup["performance"],
): number | null {
  if (seg.valueChangePctAtClose !== null) return seg.valueChangePctAtClose;
  if (seg.endedAt !== null) {
    if (!seg.startUsd || !seg.endUsd) return null;
    let startParsed: unknown;
    let endParsed: unknown;
    try {
      startParsed = JSON.parse(seg.startUsd);
      endParsed = JSON.parse(seg.endUsd);
    } catch {
      return null;
    }
    const start = parseUsdRational(startParsed);
    const end = parseUsdRational(endParsed);
    if (start && end) return pctFromUsdDelta(subUsd(end, start), start);
    return null;
  }
  return performance?.activeSegmentValueChangePct ?? null;
}

export function formatPoolFee(fee: number | null): string {
  if (fee === null || !Number.isFinite(fee)) return "—";
  return `${(fee / 10000).toFixed(2)}%`;
}

export function shortenAddress(addr: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function groupSegmentsClientSide(segments: ChainHistorySegment[]): PositionChainHistoryGroup[] {
  const grouped = new Map<string, ChainHistorySegment[]>();
  for (const seg of segments) {
    const list = grouped.get(seg.positionId) ?? [];
    list.push(seg);
    grouped.set(seg.positionId, list);
  }

  const out: PositionChainHistoryGroup[] = [];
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

export function parseChainHistoryResponse(data: unknown): PositionChainHistoryGroup[] {
  if (!data || typeof data !== "object") return [];
  const d = data as { positions?: unknown; segments?: unknown };
  if (Array.isArray(d.positions)) return d.positions as PositionChainHistoryGroup[];
  if (Array.isArray(d.segments)) return groupSegmentsClientSide(d.segments as ChainHistorySegment[]);
  return [];
}

export function removeSegmentFromGroups(
  groups: PositionChainHistoryGroup[],
  positionId: string,
  segmentIndex: number,
): PositionChainHistoryGroup[] {
  return groups
    .map((group) => {
      if (group.positionId !== positionId) return group;
      const segments = group.segments.filter((s) => s.segmentIndex !== segmentIndex);
      if (segments.length === 0) return null;
      return {
        ...group,
        hasActiveSegment: segments.some((s) => s.isActive),
        segments,
      };
    })
    .filter((g): g is PositionChainHistoryGroup => g !== null);
}
