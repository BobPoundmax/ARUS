import {
  computePositionPerformance,
  parseChain,
} from "../positionPerformanceService.js";
import { serializeUsdRational, type PositionChainSegment, type UsdRational } from "@arus/domain";
import type { InferSelectModel } from "drizzle-orm";
import type { positions } from "../../db/schema.js";

export type ChainHistorySegmentRow = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  segmentIndex: number;
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  startUsd: string | null;
  endUsd: string | null;
  feesEarnedUsd: string | null;
  valueChangePctAtClose: number | null;
  feeReturnPct: number | null;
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

function buildSegmentRow(
  p: InferSelectModel<typeof positions>,
  sync: Record<string, unknown> | null,
  seg: PositionChainSegment,
  segmentIndex: number,
): ChainHistorySegmentRow {
  return {
    positionId: p.id,
    positionLabel: p.label ?? "",
    chainId: p.chainId,
    poolToken0: typeof sync?.token0 === "string" ? sync.token0 : null,
    poolToken1: typeof sync?.token1 === "string" ? sync.token1 : null,
    poolFee: typeof sync?.fee === "number" ? sync.fee : null,
    segmentIndex,
    nftTokenId: seg.nftTokenId,
    startedAt: seg.startedAt,
    endedAt: seg.endedAt,
    isActive: seg.endedAt === null,
    startUsd: usdRationalToApiString(seg.startUsd),
    endUsd: usdRationalToApiString(seg.endUsd),
    feesEarnedUsd: usdRationalToApiString(seg.feesEarnedUsd),
    valueChangePctAtClose: seg.valueChangePctAtClose,
    feeReturnPct: seg.feeReturnPct,
    feeApr: seg.feeApr,
    closeReason: seg.closeReason,
  };
}

export function flattenChainHistoryForUser(
  rows: InferSelectModel<typeof positions>[],
): ChainHistorySegmentRow[] {
  const out: ChainHistorySegmentRow[] = [];
  for (const p of rows) {
    const automation = asRecord(p.automation);
    if (!automation) continue;
    const chain = parseChain(automation.positionChain);
    if (!chain) continue;
    const sync = asRecord(automation.syncSnapshot);
    chain.segments.forEach((seg, segmentIndex) => {
      out.push(buildSegmentRow(p, sync, seg, segmentIndex));
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function groupChainHistoryForAdmin(
  rows: InferSelectModel<typeof positions>[],
): AdminPositionChainHistory[] {
  const out: AdminPositionChainHistory[] = [];
  for (const p of rows) {
    const automation = asRecord(p.automation);
    if (!automation) continue;
    const chain = parseChain(automation.positionChain);
    if (!chain) continue;
    const sync = asRecord(automation.syncSnapshot);
    const perf = computePositionPerformance(automation, p.chainId);
    const segments = chain.segments
      .map((seg, segmentIndex) => buildSegmentRow(p, sync, seg, segmentIndex))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    out.push({
      positionId: p.id,
      positionLabel: p.label ?? "",
      chainId: p.chainId,
      poolToken0: typeof sync?.token0 === "string" ? sync.token0 : null,
      poolToken1: typeof sync?.token1 === "string" ? sync.token1 : null,
      poolFee: typeof sync?.fee === "number" ? sync.fee : null,
      chainStartedAt: chain.chainStartedAt || null,
      chainStartUsd: usdRationalToApiString(chain.chainStartUsd),
      hasActiveSegment: segments.some((s) => s.isActive),
      performance: perf
        ? {
            hasUsd: perf.hasUsd,
            feePct: perf.feePct,
            chainFeeApr: perf.chainFeeApr,
            feeApr: perf.feeApr,
            activeSegmentValueChangePct: perf.activeSegmentValueChangePct,
          }
        : null,
      segments,
    });
  }
  return out.sort((a, b) => (b.chainStartedAt ?? "").localeCompare(a.chainStartedAt ?? ""));
}

export function deleteClosedChainSegment(
  automation: Record<string, unknown>,
  segmentIndex: number,
): { automation: Record<string, unknown>; deleted: boolean } {
  const chain = parseChain(automation.positionChain);
  if (!chain) return { automation, deleted: false };
  if (segmentIndex < 0 || segmentIndex >= chain.segments.length) {
    return { automation, deleted: false };
  }
  const seg = chain.segments[segmentIndex]!;
  if (seg.endedAt === null) return { automation, deleted: false };

  const archived = Array.isArray(automation.archivedChainSegments)
    ? [...(automation.archivedChainSegments as unknown[])]
    : [];
  archived.push(seg);

  const segments = chain.segments.filter((_, i) => i !== segmentIndex);
  if (segments.length === 0) {
    const next = { ...automation };
    delete next.positionChain;
    next.archivedChainSegments = archived;
    return { automation: next, deleted: true };
  }

  return {
    automation: {
      ...automation,
      archivedChainSegments: archived,
      positionChain: {
        ...chain,
        segments,
      },
    },
    deleted: true,
  };
}
