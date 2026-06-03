import {
  computePositionPerformance,
  parseChain,
  serializeChain,
} from "../positionPerformanceService.js";
import { serializeUsdRational, parseUsdRational, type PositionChainSegment, type UsdRational } from "@arus/domain";
import type { InferSelectModel } from "drizzle-orm";
import type { positions } from "../../db/schema.js";

export type ChainHistorySegmentSource = "chain" | "archived";

export type ChainHistorySegmentRow = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  segmentIndex: number;
  segmentSource: ChainHistorySegmentSource;
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  hiddenByUserAt: string | null;
  startUsd: string | null;
  endUsd: string | null;
  feesEarnedUsd: string | null;
  valueChangePctAtClose: number | null;
  principalChangePctAtClose: number | null;
  feeReturnPct: number | null;
  netBalanceChangePctAtClose: number | null;
  feeApr: number | null;
  closeReason: string | null;
};

export type AdminPositionChainHistory = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  chainStartedAt: string | null;
  chainStartUsd: string | null;
  hasActiveSegment: boolean;
  performance: {
    hasUsd: boolean;
    feePct: number | null;
    chainFeeApr: number | null;
    feeApr: number | null;
    activeSegmentValueChangePct: number | null;
  } | null;
  segments: ChainHistorySegmentRow[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function usdRationalToApiString(value: UsdRational | null): string | null {
  if (!value) return null;
  return JSON.stringify(serializeUsdRational(value));
}

function parseArchivedSegment(raw: unknown): PositionChainSegment | null {
  const s = asRecord(raw);
  if (!s) return null;
  return {
    nftTokenId: String(s.nftTokenId ?? ""),
    startedAt: String(s.startedAt ?? ""),
    endedAt: typeof s.endedAt === "string" ? s.endedAt : null,
    startUsd: parseUsdRational(s.startUsd),
    endUsd: parseUsdRational(s.endUsd),
    feesEarnedUsd: parseUsdRational(s.feesEarnedUsd),
    ilPctAtClose: typeof s.ilPctAtClose === "number" ? s.ilPctAtClose : null,
    valueChangePctAtClose:
      typeof s.valueChangePctAtClose === "number" ? s.valueChangePctAtClose : null,
    principalChangePctAtClose:
      typeof s.principalChangePctAtClose === "number" ? s.principalChangePctAtClose : null,
    netBalanceChangePctAtClose:
      typeof s.netBalanceChangePctAtClose === "number" ? s.netBalanceChangePctAtClose : null,
    closeSyncSnapshot: asRecord(s.closeSyncSnapshot),
    feeReturnPct: typeof s.feeReturnPct === "number" ? s.feeReturnPct : null,
    feeApr: typeof s.feeApr === "number" ? s.feeApr : null,
    closeReason:
      s.closeReason === "rebalance" ||
      s.closeReason === "manual_rebalance" ||
      s.closeReason === "closed"
        ? (s.closeReason as "rebalance" | "manual_rebalance" | "closed")
        : null,
    hiddenByUserAt: typeof s.hiddenByUserAt === "string" ? s.hiddenByUserAt : null,
  };
}

function buildSegmentRow(
  p: InferSelectModel<typeof positions>,
  sync: Record<string, unknown> | null,
  seg: PositionChainSegment,
  segmentIndex: number,
  segmentSource: ChainHistorySegmentSource,
): ChainHistorySegmentRow {
  return {
    positionId: p.id,
    positionLabel: p.label ?? "",
    chainId: p.chainId,
    poolToken0: typeof sync?.token0 === "string" ? sync.token0 : null,
    poolToken1: typeof sync?.token1 === "string" ? sync.token1 : null,
    poolFee: typeof sync?.fee === "number" ? sync.fee : null,
    segmentIndex,
    segmentSource,
    nftTokenId: seg.nftTokenId,
    startedAt: seg.startedAt,
    endedAt: seg.endedAt,
    isActive: seg.endedAt === null,
    hiddenByUserAt: seg.hiddenByUserAt ?? null,
    startUsd: usdRationalToApiString(seg.startUsd),
    endUsd: usdRationalToApiString(seg.endUsd),
    feesEarnedUsd: usdRationalToApiString(seg.feesEarnedUsd),
    valueChangePctAtClose: seg.valueChangePctAtClose,
    principalChangePctAtClose:
      seg.principalChangePctAtClose ?? seg.valueChangePctAtClose ?? null,
    feeReturnPct: seg.feeReturnPct,
    netBalanceChangePctAtClose: seg.netBalanceChangePctAtClose ?? null,
    feeApr: seg.feeApr,
    closeReason: seg.closeReason,
  };
}

function flattenChainSegmentsFromPosition(
  p: InferSelectModel<typeof positions>,
  options: { includeHidden: boolean; includeArchived: boolean },
): ChainHistorySegmentRow[] {
  const out: ChainHistorySegmentRow[] = [];
  const automation = asRecord(p.automation);
  if (!automation) return out;

  const sync = asRecord(automation.syncSnapshot);
  const chain = parseChain(automation.positionChain);
  if (chain) {
    chain.segments.forEach((seg, segmentIndex) => {
      if (!options.includeHidden && seg.hiddenByUserAt) return;
      out.push(buildSegmentRow(p, sync, seg, segmentIndex, "chain"));
    });
  }

  if (options.includeArchived && Array.isArray(automation.archivedChainSegments)) {
    automation.archivedChainSegments.forEach((raw, segmentIndex) => {
      const seg = parseArchivedSegment(raw);
      if (!seg) return;
      out.push(buildSegmentRow(p, sync, seg, segmentIndex, "archived"));
    });
  }

  return out;
}

export function flattenChainHistoryForUser(
  rows: InferSelectModel<typeof positions>[],
): ChainHistorySegmentRow[] {
  const out: ChainHistorySegmentRow[] = [];
  for (const p of rows) {
    out.push(...flattenChainSegmentsFromPosition(p, { includeHidden: false, includeArchived: false }));
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function flattenChainHistoryForAdmin(
  rows: InferSelectModel<typeof positions>[],
): ChainHistorySegmentRow[] {
  const out: ChainHistorySegmentRow[] = [];
  for (const p of rows) {
    out.push(...flattenChainSegmentsFromPosition(p, { includeHidden: true, includeArchived: true }));
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function buildAdminGroupsFromFlatSegments(
  segments: ChainHistorySegmentRow[],
  rows: InferSelectModel<typeof positions>[],
): AdminPositionChainHistory[] {
  const rowById = new Map(rows.map((p) => [p.id, p]));
  const grouped = new Map<string, ChainHistorySegmentRow[]>();

  for (const seg of segments) {
    const list = grouped.get(seg.positionId) ?? [];
    list.push(seg);
    grouped.set(seg.positionId, list);
  }

  const out: AdminPositionChainHistory[] = [];
  for (const [positionId, segs] of grouped) {
    const p = rowById.get(positionId);
    if (!p) continue;
    const automation = asRecord(p.automation);
    if (!automation) continue;

    const chain = parseChain(automation.positionChain);
    const sync = asRecord(automation.syncSnapshot);
    const perf = computePositionPerformance(automation, p.chainId);
    const sortedSegs = [...segs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const first = sortedSegs[0]!;

    out.push({
      positionId,
      positionLabel: first.positionLabel,
      chainId: first.chainId,
      poolToken0: first.poolToken0 ?? (typeof sync?.token0 === "string" ? sync.token0 : null),
      poolToken1: first.poolToken1 ?? (typeof sync?.token1 === "string" ? sync.token1 : null),
      poolFee: first.poolFee ?? (typeof sync?.fee === "number" ? sync.fee : null),
      chainStartedAt: chain?.chainStartedAt ?? first.startedAt,
      chainStartUsd: chain ? usdRationalToApiString(chain.chainStartUsd) : first.startUsd,
      hasActiveSegment: sortedSegs.some((s) => s.isActive && s.segmentSource === "chain"),
      performance: perf
        ? {
            hasUsd: perf.hasUsd,
            feePct: perf.feePct,
            chainFeeApr: perf.chainFeeApr,
            feeApr: perf.feeApr,
            activeSegmentValueChangePct: perf.activeSegmentValueChangePct,
          }
        : null,
      segments: sortedSegs,
    });
  }

  return out.sort((a, b) => (b.chainStartedAt ?? "").localeCompare(a.chainStartedAt ?? ""));
}

/** @deprecated Use flattenChainHistoryForUser + buildAdminGroupsFromFlatSegments */
export function groupChainHistoryForAdmin(
  rows: InferSelectModel<typeof positions>[],
): AdminPositionChainHistory[] {
  const segments = flattenChainHistoryForAdmin(rows);
  return buildAdminGroupsFromFlatSegments(segments, rows);
}

export function hideChainSegmentByUser(
  automation: Record<string, unknown>,
  segmentIndex: number,
  hiddenAt: string = new Date().toISOString(),
): { automation: Record<string, unknown>; hidden: boolean } {
  const chain = parseChain(automation.positionChain);
  if (!chain) return { automation, hidden: false };
  if (segmentIndex < 0 || segmentIndex >= chain.segments.length) {
    return { automation, hidden: false };
  }
  const seg = chain.segments[segmentIndex]!;
  if (seg.hiddenByUserAt) return { automation, hidden: true };

  const segments = chain.segments.map((s, i) =>
    i === segmentIndex ? { ...s, hiddenByUserAt: hiddenAt } : s,
  );

  return {
    automation: {
      ...automation,
      positionChain: serializeChain({ ...chain, segments }),
    },
    hidden: true,
  };
}

/** @deprecated Use hideChainSegmentByUser */
export function deleteClosedChainSegment(
  automation: Record<string, unknown>,
  segmentIndex: number,
): { automation: Record<string, unknown>; deleted: boolean } {
  const { automation: next, hidden } = hideChainSegmentByUser(automation, segmentIndex);
  return { automation: next, deleted: hidden };
}

export function purgeChainSegmentPermanently(
  automation: Record<string, unknown>,
  segmentIndex: number,
  source: ChainHistorySegmentSource = "chain",
): { automation: Record<string, unknown>; purged: boolean } {
  if (source === "archived") {
    const archived = Array.isArray(automation.archivedChainSegments)
      ? [...(automation.archivedChainSegments as unknown[])]
      : [];
    if (segmentIndex < 0 || segmentIndex >= archived.length) {
      return { automation, purged: false };
    }
    archived.splice(segmentIndex, 1);
    const next = { ...automation };
    if (archived.length === 0) {
      delete next.archivedChainSegments;
    } else {
      next.archivedChainSegments = archived;
    }
    return { automation: next, purged: true };
  }

  const chain = parseChain(automation.positionChain);
  if (!chain) return { automation, purged: false };
  if (segmentIndex < 0 || segmentIndex >= chain.segments.length) {
    return { automation, purged: false };
  }

  const segments = chain.segments.filter((_, i) => i !== segmentIndex);
  if (segments.length === 0) {
    const next = { ...automation };
    delete next.positionChain;
    return { automation: next, purged: true };
  }

  return {
    automation: {
      ...automation,
      positionChain: serializeChain({ ...chain, segments }),
    },
    purged: true,
  };
}
