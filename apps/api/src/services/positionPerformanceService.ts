import {
  addUsd,
  annualizeFeePct,
  buildBaselineFromSync,
  clampAutoRebalanceBufferSettings,
  computePerformanceMetrics,
  daysBetween,
  feesUncollectedUsdFromSync,
  initialChain,
  initialLedger,
  parseUsdRational,
  pctFromUsdDelta,
  principalUsdFromSync,
  serializeUsdRational,
  simplifyRational,
  subUsd,
  syncAmountsFromRecord,
  updateFeeLedger,
  usdRationalToNumber,
  zeroUsd,
  type ComputedPerformance,
  type PerformanceBaseline,
  type PerformanceLedger,
  type PositionChain,
  type TokenMeta,
  type UsdRational,
} from "@arus/domain";
import { getAddress } from "viem";
import { getTokens } from "./registry.js";
import { isRebalanceInFlightAutomation } from "./rebalance/rebalanceInFlight.js";
import { parseAutoRebalanceSettings } from "./uniswap/autoRebalance.js";
import { liquidityBigIntFromSyncSnapshot } from "./uniswap/rebalanceCalls.js";
import { clearNftTrackingDriftFlags } from "./rebalance/positionNftTracking.js";

export type PerformanceDto = ComputedPerformance;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function isPerformanceLedgerFrozen(automation: Record<string, unknown>): boolean {
  return (
    isRebalanceInFlightAutomation(automation) || automation.recoveryPending === true
  );
}

function touchPerformanceLedgerSyncOnly(
  ledger: PerformanceLedger,
  syncedAt: string,
): PerformanceLedger {
  return { ...ledger, lastSyncedAt: syncedAt };
}

/** Fee return above this fraction of segment principal is treated as corrupted ledger data. */
const INFLATED_FEE_RETURN_RATIO = 0.15;

export function getTokenMetaForSync(
  chainId: number,
  syncRecord: Record<string, unknown>,
): TokenMeta | null {
  const token0 = typeof syncRecord.token0 === "string" ? syncRecord.token0 : null;
  const token1 = typeof syncRecord.token1 === "string" ? syncRecord.token1 : null;
  if (!token0 || !token1) return null;
  const tokens = getTokens(chainId);
  let addr0: string;
  let addr1: string;
  try {
    addr0 = getAddress(token0).toLowerCase();
    addr1 = getAddress(token1).toLowerCase();
  } catch {
    return null;
  }
  const row0 = tokens.find((t) => t.address.toLowerCase() === addr0);
  const row1 = tokens.find((t) => t.address.toLowerCase() === addr1);
  if (!row0 || !row1) return null;
  return {
    symbol0: row0.symbol,
    symbol1: row1.symbol,
    dec0: row0.decimals,
    dec1: row1.decimals,
  };
}

function parseBaseline(raw: unknown): PerformanceBaseline | null {
  const o = asRecord(raw);
  if (!o) return null;
  return {
    capturedAt: String(o.capturedAt ?? ""),
    usd: parseUsdRational(o.usd),
    amount0: String(o.amount0 ?? "0"),
    amount1: String(o.amount1 ?? "0"),
    sqrtPriceX96: String(o.sqrtPriceX96 ?? "0"),
    token0: String(o.token0 ?? ""),
    token1: String(o.token1 ?? ""),
  };
}

function parseLedger(raw: unknown): PerformanceLedger | null {
  const o = asRecord(raw);
  if (!o) return null;
  return {
    feesCollectedUsd: parseUsdRational(o.feesCollectedUsd) ?? zeroUsd(),
    lastUncollectedUsd: parseUsdRational(o.lastUncollectedUsd),
    lastSyncedAt: typeof o.lastSyncedAt === "string" ? o.lastSyncedAt : null,
  };
}

function parseChain(raw: unknown): PositionChain | null {
  const o = asRecord(raw);
  if (!o || !Array.isArray(o.segments)) return null;
  const segments = o.segments
    .map((seg) => {
      const s = asRecord(seg);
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
          s.closeReason === "closed" ||
          s.closeReason === "recovery_abandoned"
            ? (s.closeReason as "rebalance" | "manual_rebalance" | "closed" | "recovery_abandoned")
            : null,
        hiddenByUserAt: typeof s.hiddenByUserAt === "string" ? s.hiddenByUserAt : null,
      };
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);
  if (segments.length === 0) return null;
  return {
    chainStartedAt: String(o.chainStartedAt ?? segments[0]!.startedAt),
    chainStartUsd: parseUsdRational(o.chainStartUsd),
    chainFeesCollectedUsd: parseUsdRational(o.chainFeesCollectedUsd) ?? zeroUsd(),
    segments,
  };
}

function serializeBaseline(b: PerformanceBaseline): Record<string, unknown> {
  return {
    capturedAt: b.capturedAt,
    usd: b.usd ? serializeUsdRational(b.usd) : null,
    amount0: b.amount0,
    amount1: b.amount1,
    sqrtPriceX96: b.sqrtPriceX96,
    token0: b.token0,
    token1: b.token1,
  };
}

function serializeLedger(l: PerformanceLedger): Record<string, unknown> {
  return {
    feesCollectedUsd: serializeUsdRational(l.feesCollectedUsd),
    lastUncollectedUsd: l.lastUncollectedUsd
      ? serializeUsdRational(l.lastUncollectedUsd)
      : null,
    lastSyncedAt: l.lastSyncedAt,
  };
}

function serializeChain(c: PositionChain): Record<string, unknown> {
  return {
    chainStartedAt: c.chainStartedAt,
    chainStartUsd: c.chainStartUsd ? serializeUsdRational(c.chainStartUsd) : null,
    chainFeesCollectedUsd: serializeUsdRational(c.chainFeesCollectedUsd),
    segments: c.segments.map((s) => ({
      nftTokenId: s.nftTokenId,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      startUsd: s.startUsd ? serializeUsdRational(s.startUsd) : null,
      endUsd: s.endUsd ? serializeUsdRational(s.endUsd) : null,
      feesEarnedUsd: s.feesEarnedUsd ? serializeUsdRational(s.feesEarnedUsd) : null,
      ilPctAtClose: s.ilPctAtClose,
      valueChangePctAtClose: s.valueChangePctAtClose,
      principalChangePctAtClose: s.principalChangePctAtClose,
      netBalanceChangePctAtClose: s.netBalanceChangePctAtClose,
      closeSyncSnapshot: s.closeSyncSnapshot,
      feeReturnPct: s.feeReturnPct,
      feeApr: s.feeApr,
      closeReason: s.closeReason,
      ...(s.hiddenByUserAt ? { hiddenByUserAt: s.hiddenByUserAt } : {}),
    })),
  };
}

export function computePositionPerformance(
  automation: unknown,
  chainId: number,
): PerformanceDto | null {
  const automationObj = asRecord(automation);
  if (!automationObj) return null;
  const auto = parseAutoRebalanceSettings(automation);
  if (!auto.enabled) return null;

  const syncRecord = asRecord(automationObj.syncSnapshot);
  if (!syncRecord) return null;
  const meta = getTokenMetaForSync(chainId, syncRecord);
  if (!meta) return null;

  const sync = syncAmountsFromRecord(syncRecord);
  const baseline = parseBaseline(automationObj.performanceBaseline);
  const ledger = parseLedger(automationObj.performanceLedger);
  const chain = parseChain(automationObj.positionChain);

  return computePerformanceMetrics({
    baseline,
    ledger,
    chain,
    sync,
    meta,
  });
}

export function capturePerformanceOnAutoEnable(params: {
  automation: Record<string, unknown>;
  chainId: number;
  nftTokenId: string;
  nowIso?: string;
}): Record<string, unknown> {
  const { automation, chainId, nftTokenId } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const syncRecord = asRecord(automation.syncSnapshot);
  if (!syncRecord) return automation;

  const meta = getTokenMetaForSync(chainId, syncRecord);
  if (!meta) {
    return {
      ...automation,
      performanceLedger: serializeLedger(initialLedger()),
    };
  }

  const sync = syncAmountsFromRecord(syncRecord);
  const baseline = buildBaselineFromSync(sync, syncRecord, meta, nowIso);
  const startUsd = baseline.usd;
  const chain = initialChain(nftTokenId, startUsd, nowIso);
  const uncollected = feesUncollectedUsdFromSync(sync, meta);
  const ledger = updateFeeLedger(initialLedger(), uncollected, nowIso);

  return {
    ...automation,
    performanceBaseline: serializeBaseline(baseline),
    performanceLedger: serializeLedger(ledger),
    positionChain: serializeChain(chain),
  };
}

/** Backfill positionChain when auto-rebalance is on but chain was never captured (e.g. meta missing at enable time). */
export function bootstrapPositionChainIfMissing(params: {
  automation: Record<string, unknown>;
  chainId: number;
  nftTokenId: string;
  syncedAt?: string;
}): Record<string, unknown> {
  if (!parseAutoRebalanceSettings(params.automation).enabled) return params.automation;
  if (parseChain(params.automation.positionChain)) return params.automation;
  const syncRecord = asRecord(params.automation.syncSnapshot);
  if (!syncRecord) return params.automation;
  if (!syncSnapshotRepresentsFundedPosition(syncRecord, undefined, params.chainId)) {
    return params.automation;
  }
  return capturePerformanceOnAutoEnable({
    automation: params.automation,
    chainId: params.chainId,
    nftTokenId: params.nftTokenId,
    nowIso: params.syncedAt,
  });
}

function hasPositiveSegmentStartUsd(startUsd: UsdRational | null): boolean {
  const n = usdRationalToNumber(startUsd);
  return n !== null && n > 0;
}

/** True when sync snapshot reflects a funded position (not a failed empty mint). */
function syncSnapshotRepresentsFundedPosition(
  syncRecord: Record<string, unknown>,
  tokenMeta?: TokenMeta | null,
  chainId?: number,
): boolean {
  if (liquidityBigIntFromSyncSnapshot(syncRecord) > 0n) return true;
  const meta =
    tokenMeta ?? (chainId != null ? getTokenMetaForSync(chainId, syncRecord) : null);
  if (meta) {
    const principal = principalUsdFromSync(syncAmountsFromRecord(syncRecord), meta);
    const n = usdRationalToNumber(principal);
    if (n !== null && n >= 0.01) return true;
  }
  const amount0 = syncRecord.amount0;
  const amount1 = syncRecord.amount1;
  if (typeof amount0 === "string" && amount0 !== "0" && amount0.length > 0) return true;
  if (typeof amount1 === "string" && amount1 !== "0" && amount1.length > 0) return true;
  return false;
}

function segmentMetricsAtClose(params: {
  sync: ReturnType<typeof syncAmountsFromRecord>;
  meta: TokenMeta;
  segmentStartUsd: UsdRational | null;
  segmentStartedAt: string;
  ledger: PerformanceLedger;
  endedAt: string;
  endUsd: UsdRational | null;
}): {
  valueChangePctAtClose: number | null;
  principalChangePctAtClose: number | null;
  feeReturnPct: number | null;
  feeApr: number | null;
  feesEarnedUsd: UsdRational | null;
  netBalanceChangePctAtClose: number | null;
} {
  const { sync, meta, segmentStartUsd, segmentStartedAt, ledger, endedAt, endUsd } = params;
  const validStart = hasPositiveSegmentStartUsd(segmentStartUsd);

  const valueChangePctAtClose =
    validStart && endUsd && segmentStartUsd
      ? pctFromUsdDelta(subUsd(endUsd, segmentStartUsd), segmentStartUsd)
      : null;

  const principalChangePctAtClose = valueChangePctAtClose;

  let segmentFees: UsdRational | null = null;
  let feeReturnPct: number | null = null;
  let feeApr: number | null = null;
  if (validStart && segmentStartUsd) {
    const uncollected = feesUncollectedUsdFromSync(sync, meta);
    segmentFees = addUsd(ledger.feesCollectedUsd, uncollected ?? zeroUsd());
    feeReturnPct = pctFromUsdDelta(segmentFees, segmentStartUsd);
    const days = daysBetween(segmentStartedAt, endedAt);
    feeApr = feeReturnPct !== null ? annualizeFeePct(feeReturnPct, days) : null;
  }

  let netBalanceChangePctAtClose: number | null = null;
  if (validStart && segmentStartUsd && endUsd) {
    const uncollected = feesUncollectedUsdFromSync(sync, meta);
    const feesPart = addUsd(ledger.feesCollectedUsd, uncollected ?? zeroUsd());
    const endWithFees = addUsd(endUsd, feesPart);
    netBalanceChangePctAtClose = pctFromUsdDelta(
      subUsd(endWithFees, segmentStartUsd),
      segmentStartUsd,
    );
  }

  return {
    valueChangePctAtClose,
    principalChangePctAtClose,
    feeReturnPct,
    feeApr,
    feesEarnedUsd: segmentFees,
    netBalanceChangePctAtClose,
  };
}

/** Freeze pre-exit sync snapshot on the active segment (first-write-wins). */
export function stampSegmentCloseSnapshot(params: {
  automation: Record<string, unknown>;
  closeSyncSnapshot: Record<string, unknown>;
  chainId?: number;
}): Record<string, unknown> {
  const chain = parseChain(params.automation.positionChain);
  if (!chain) {
    if (params.automation.preRebalanceCloseSnapshot) return params.automation;
    return {
      ...params.automation,
      preRebalanceCloseSnapshot: params.closeSyncSnapshot,
    };
  }

  const activeIdx = chain.segments.findIndex((s) => s.endedAt === null);
  if (activeIdx < 0) return params.automation;

  const active = chain.segments[activeIdx]!;
  if (active.closeSyncSnapshot) return params.automation;

  const segments = [...chain.segments];
  segments[activeIdx] = { ...active, closeSyncSnapshot: params.closeSyncSnapshot };

  let nextAutomation: Record<string, unknown> = {
    ...params.automation,
    positionChain: serializeChain({ ...chain, segments }),
  };

  if (params.chainId != null) {
    const meta = getTokenMetaForSync(params.chainId, params.closeSyncSnapshot);
    if (meta) {
      const closeSync = syncAmountsFromRecord(params.closeSyncSnapshot);
      const uncollected = feesUncollectedUsdFromSync(closeSync, meta);
      const ledger = parseLedger(params.automation.performanceLedger) ?? initialLedger();
      nextAutomation = {
        ...nextAutomation,
        performanceLedger: serializeLedger({
          ...ledger,
          lastUncollectedUsd: uncollected ?? ledger.lastUncollectedUsd,
          lastSyncedAt: new Date().toISOString(),
        }),
      };
    }
  }

  return nextAutomation;
}

/** Stamp from `automation.syncSnapshot` when auto-rebalance performance tracking is active. */
export function stampSegmentCloseFromAutomation(
  automation: Record<string, unknown> | null,
  chainId?: number,
): Record<string, unknown> | null {
  if (!automation) return null;
  if (!parseAutoRebalanceSettings(automation).enabled) return null;
  const syncRecord = asRecord(automation.syncSnapshot);
  if (!syncRecord) return null;
  return stampSegmentCloseSnapshot({ automation, closeSyncSnapshot: syncRecord, chainId });
}

/**
 * Record exit-time USD metrics on the active segment while it remains open (tail mint pending).
 * Uses frozen `closeSyncSnapshot` so value change does not show -100% after liquidity syncs to zero.
 */
export function stampActiveSegmentExitInterimMetrics(
  automation: Record<string, unknown>,
  params: { chainId: number; nowIso?: string; tokenMeta?: TokenMeta | null },
): Record<string, unknown> {
  const chain = parseChain(automation.positionChain);
  if (!chain) return automation;

  const activeIdx = chain.segments.findIndex((s) => s.endedAt === null);
  if (activeIdx < 0) return automation;

  const active = chain.segments[activeIdx]!;
  const closeSyncRecord = active.closeSyncSnapshot;
  if (!closeSyncRecord) return automation;
  if (active.valueChangePctAtClose !== null && active.endUsd !== null) return automation;
  if (!hasPositiveSegmentStartUsd(active.startUsd)) return automation;

  const meta = params.tokenMeta ?? getTokenMetaForSync(params.chainId, closeSyncRecord);
  if (!meta) return automation;

  const ledger = parseLedger(automation.performanceLedger) ?? initialLedger();
  const closeSync = syncAmountsFromRecord(closeSyncRecord);
  const endUsd = principalUsdFromSync(closeSync, meta);
  if (!endUsd) return automation;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const closeStats = segmentMetricsAtClose({
    sync: closeSync,
    meta,
    segmentStartUsd: active.startUsd,
    segmentStartedAt: active.startedAt,
    ledger,
    endedAt: nowIso,
    endUsd,
  });

  const segments = [...chain.segments];
  segments[activeIdx] = {
    ...active,
    endUsd,
    valueChangePctAtClose: closeStats.valueChangePctAtClose,
    principalChangePctAtClose: closeStats.principalChangePctAtClose,
    feesEarnedUsd: closeStats.feesEarnedUsd,
    feeReturnPct: closeStats.feeReturnPct,
    feeApr: closeStats.feeApr,
    netBalanceChangePctAtClose: closeStats.netBalanceChangePctAtClose,
  };

  return {
    ...automation,
    positionChain: serializeChain({ ...chain, segments }),
  };
}

/** End the active segment after recovery is abandoned (no new NFT segment). */
export function closeActiveSegmentForRecoveryAbandon(
  automation: Record<string, unknown>,
  chainId: number,
  nowIso?: string,
): Record<string, unknown> {
  let next = stampActiveSegmentExitInterimMetrics(automation, { chainId, nowIso });
  const chain = parseChain(next.positionChain);
  if (!chain) return next;

  const activeIdx = chain.segments.findIndex((s) => s.endedAt === null);
  if (activeIdx < 0) return next;

  const active = chain.segments[activeIdx]!;
  if (active.endedAt !== null) return next;

  const endedAt = nowIso ?? new Date().toISOString();
  const segments = [...chain.segments];
  segments[activeIdx] = {
    ...active,
    endedAt,
    closeReason: "recovery_abandoned",
  };

  return {
    ...next,
    positionChain: serializeChain({ ...chain, segments }),
  };
}

/** Close the active segment and open a new one when mint linked but sync rollover did not run. */
export function ensureSegmentRolloverAfterRecoveryMint(params: {
  automation: Record<string, unknown>;
  chainId: number;
  oldNftTokenId: string;
  newNftTokenId: string;
  nowIso?: string;
}): Record<string, unknown> {
  if (params.oldNftTokenId === params.newNftTokenId) return params.automation;
  const openSync = asRecord(params.automation.syncSnapshot);
  if (openSync && !syncSnapshotRepresentsFundedPosition(openSync, undefined, params.chainId)) {
    return params.automation;
  }
  const chain = parseChain(params.automation.positionChain);
  if (!chain) {
    const closeSyncRecord =
      asRecord(params.automation.preRebalanceCloseSnapshot) ??
      asRecord(params.automation.syncSnapshot);
    if (!closeSyncRecord) return params.automation;
    let automation = bootstrapPositionChainIfMissing({
      automation: params.automation,
      chainId: params.chainId,
      nftTokenId: params.oldNftTokenId,
      syncedAt: params.nowIso,
    });
    const bootChain = parseChain(automation.positionChain);
    if (!bootChain) {
      automation = capturePerformanceOnAutoEnable({
        automation,
        chainId: params.chainId,
        nftTokenId: params.oldNftTokenId,
        nowIso: params.nowIso,
      });
    }
    if (!parseChain(automation.positionChain)) return params.automation;
    const next = closeAndOpenSegment({
      automation,
      chainId: params.chainId,
      oldNftTokenId: params.oldNftTokenId,
      newNftTokenId: params.newNftTokenId,
      closeReason: "rebalance",
      closeSyncRecord,
      nowIso: params.nowIso ?? new Date().toISOString(),
    });
    if (next !== automation) {
      const cleaned = { ...next };
      delete cleaned.preRebalanceCloseSnapshot;
      return cleaned;
    }
    return params.automation;
  }
  const active = chain.segments.find((s) => s.endedAt === null);
  if (!active || active.nftTokenId !== params.oldNftTokenId) return params.automation;
  return closeAndOpenSegment({
    automation: params.automation,
    chainId: params.chainId,
    oldNftTokenId: params.oldNftTokenId,
    newNftTokenId: params.newNftTokenId,
    closeReason: "rebalance",
    nowIso: params.nowIso ?? new Date().toISOString(),
  });
}

export function closeAndOpenSegment(params: {
  automation: Record<string, unknown>;
  chainId: number;
  oldNftTokenId: string;
  newNftTokenId: string;
  closeReason: "rebalance" | "manual_rebalance";
  /** Principal at close — last sync of the old NFT before mint (not the new position). */
  closeSyncRecord?: Record<string, unknown> | null;
  /** @internal Optional override for unit tests (skips registry lookup). */
  tokenMeta?: TokenMeta | null;
  nowIso?: string;
}): Record<string, unknown> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const openSyncRecord = asRecord(params.automation.syncSnapshot);
  const chain = parseChain(params.automation.positionChain);
  const baseline = parseBaseline(params.automation.performanceBaseline);
  const ledger = parseLedger(params.automation.performanceLedger) ?? initialLedger();
  if (!openSyncRecord || !chain || !baseline) {
    return params.automation;
  }

  const segments = [...chain.segments];
  const activeIdx = chain.segments.findIndex((s) => s.endedAt === null);
  if (activeIdx < 0) return params.automation;

  const active = segments[activeIdx]!;
  const closeSyncRecord =
    active.closeSyncSnapshot ?? params.closeSyncRecord ?? openSyncRecord;
  const meta =
    params.tokenMeta ??
    getTokenMetaForSync(params.chainId, closeSyncRecord) ??
    getTokenMetaForSync(params.chainId, openSyncRecord);
  if (!meta) return params.automation;

  const openSync = syncAmountsFromRecord(openSyncRecord);
  const closeSync = syncAmountsFromRecord(closeSyncRecord);
  const endUsd = principalUsdFromSync(closeSync, meta);
  const closeStats = segmentMetricsAtClose({
    sync: closeSync,
    meta,
    segmentStartUsd: active.startUsd,
    segmentStartedAt: active.startedAt,
    ledger,
    endedAt: nowIso,
    endUsd,
  });
  segments[activeIdx] = {
    ...active,
    endedAt: nowIso,
    endUsd,
    feesEarnedUsd: closeStats.feesEarnedUsd,
    ilPctAtClose: null,
    valueChangePctAtClose: closeStats.valueChangePctAtClose,
    principalChangePctAtClose: closeStats.principalChangePctAtClose,
    closeSyncSnapshot: null,
    feeReturnPct: closeStats.feeReturnPct,
    feeApr: closeStats.feeApr,
    netBalanceChangePctAtClose: closeStats.netBalanceChangePctAtClose,
    closeReason: params.closeReason,
  };

  const chainFeesCollected = addUsd(
    chain.chainFeesCollectedUsd,
    addUsd(ledger.feesCollectedUsd, feesUncollectedUsdFromSync(closeSync, meta) ?? zeroUsd()),
  );

  const newBaseline = buildBaselineFromSync(openSync, openSyncRecord, meta, nowIso);
  const newUncollected = feesUncollectedUsdFromSync(openSync, meta);
  const newLedger = updateFeeLedger(
    { feesCollectedUsd: zeroUsd(), lastUncollectedUsd: null, lastSyncedAt: nowIso },
    newUncollected,
    nowIso,
  );

  segments.push({
    nftTokenId: params.newNftTokenId,
    startedAt: nowIso,
    endedAt: null,
    startUsd: newBaseline.usd,
    endUsd: null,
    feesEarnedUsd: null,
    ilPctAtClose: null,
    valueChangePctAtClose: null,
    closeSyncSnapshot: null,
    feeReturnPct: null,
    feeApr: null,
    closeReason: null,
  });

  const result: Record<string, unknown> = {
    ...params.automation,
    performanceBaseline: serializeBaseline(newBaseline),
    performanceLedger: serializeLedger(newLedger),
    positionChain: serializeChain({
      ...chain,
      chainFeesCollectedUsd: chainFeesCollected,
      segments,
    }),
  };
  delete result.preRebalanceCloseSnapshot;
  return result;
}

export function applyPerformanceAfterSync(params: {
  automation: Record<string, unknown>;
  chainId: number;
  nftTokenId: string;
  syncedAt: string;
  /** Sync snapshot before this run overwrote `automation.syncSnapshot` (old NFT at close). */
  previousSyncSnapshot?: Record<string, unknown> | null;
  /** Override close reason for segment rollover (defaults to pending flag or `"rebalance"`). */
  closeReason?: "rebalance" | "manual_rebalance";
  /** @internal Optional override for unit tests (skips registry lookup). */
  tokenMeta?: TokenMeta | null;
}): Record<string, unknown> {
  const auto = parseAutoRebalanceSettings(params.automation);
  if (!auto.enabled) return params.automation;

  const syncRecord = asRecord(params.automation.syncSnapshot);
  if (!syncRecord) return params.automation;

  const meta = params.tokenMeta ?? getTokenMetaForSync(params.chainId, syncRecord);
  if (!meta) return params.automation;

  const sync = syncAmountsFromRecord(syncRecord);
  let automation = { ...params.automation };

  const chain = parseChain(automation.positionChain);
  const prevNft = chain?.segments.find((s) => s.endedAt === null)?.nftTokenId;
  const openFunded = syncSnapshotRepresentsFundedPosition(syncRecord, meta);
  if (
    chain &&
    prevNft &&
    prevNft !== params.nftTokenId &&
    openFunded &&
    parseBaseline(automation.performanceBaseline)
  ) {
    const pendingReason = params.automation.pendingRebalanceCloseReason;
    const closeReason =
      params.closeReason ??
      (pendingReason === "manual_rebalance" || pendingReason === "rebalance"
        ? pendingReason
        : "rebalance");
    automation = closeAndOpenSegment({
      automation,
      chainId: params.chainId,
      oldNftTokenId: prevNft,
      newNftTokenId: params.nftTokenId,
      closeReason,
      closeSyncRecord: params.previousSyncSnapshot ?? undefined,
      tokenMeta: params.tokenMeta,
      nowIso: params.syncedAt,
    });
    delete automation.rebalanceInFlight;
    delete automation.pendingRebalanceCloseReason;
  }

  const ledger = parseLedger(automation.performanceLedger) ?? initialLedger();
  if (isPerformanceLedgerFrozen(automation)) {
    return {
      ...automation,
      performanceLedger: serializeLedger(
        touchPerformanceLedgerSyncOnly(ledger, params.syncedAt),
      ),
    };
  }

  const uncollected = feesUncollectedUsdFromSync(sync, meta);
  const nextLedger = updateFeeLedger(ledger, uncollected, params.syncedAt);

  return {
    ...automation,
    performanceLedger: serializeLedger(nextLedger),
  };
}

function repairInflatedSegmentFees(
  feesEarnedUsd: UsdRational,
  startUsd: UsdRational,
): UsdRational {
  const feesN = usdRationalToNumber(feesEarnedUsd);
  const startN = usdRationalToNumber(startUsd);
  if (feesN === null || startN === null || startN <= 0 || feesN <= startN * 0.5) {
    return feesEarnedUsd;
  }
  const residual = Math.max(0, feesN - startN);
  return simplifyRational({
    num: BigInt(Math.round(residual * 100)),
    den: 100n,
  });
}

/**
 * Recompute inflated segment fee metrics from frozen close snapshots or principal-poison heuristics.
 * Also rebuilds `chainFeesCollectedUsd` from closed segment totals.
 */
export function recomputeCorruptedSegmentFees(
  automation: Record<string, unknown>,
  chainId: number,
  tokenMeta?: TokenMeta | null,
): { automation: Record<string, unknown>; fixedCount: number } {
  const chain = parseChain(automation.positionChain);
  if (!chain) return { automation, fixedCount: 0 };

  let fixedCount = 0;
  let chainFeesCollected = zeroUsd();
  const segments = chain.segments.map((seg) => {
    if (!seg.endedAt || !seg.startUsd || !seg.feesEarnedUsd) {
      return seg;
    }

    const startN = usdRationalToNumber(seg.startUsd);
    const feesN = usdRationalToNumber(seg.feesEarnedUsd);
    if (startN === null || feesN === null) {
      return seg;
    }
    if (startN <= 0) {
      if (feesN > 0.001) {
        fixedCount += 1;
        return {
          ...seg,
          feesEarnedUsd: null,
          feeReturnPct: null,
          feeApr: null,
          netBalanceChangePctAtClose: null,
        };
      }
      return seg;
    }

    let nextSeg = seg;
    const inflated = feesN / startN > INFLATED_FEE_RETURN_RATIO;

    if (seg.closeSyncSnapshot) {
      const meta = tokenMeta ?? getTokenMetaForSync(chainId, seg.closeSyncSnapshot);
      if (meta) {
        const closeSync = syncAmountsFromRecord(seg.closeSyncSnapshot);
        const endUsd = seg.endUsd ?? principalUsdFromSync(closeSync, meta);
        const stats = segmentMetricsAtClose({
          sync: closeSync,
          meta,
          segmentStartUsd: seg.startUsd,
          segmentStartedAt: seg.startedAt,
          ledger: initialLedger(),
          endedAt: seg.endedAt,
          endUsd,
        });
        const recomputedN = usdRationalToNumber(stats.feesEarnedUsd);
        if (recomputedN !== null && Math.abs(recomputedN - feesN) > 0.001) {
          fixedCount += 1;
          nextSeg = {
            ...seg,
            feesEarnedUsd: stats.feesEarnedUsd,
            feeReturnPct: stats.feeReturnPct,
            feeApr: stats.feeApr,
            valueChangePctAtClose: stats.valueChangePctAtClose,
            principalChangePctAtClose: stats.principalChangePctAtClose,
            netBalanceChangePctAtClose: stats.netBalanceChangePctAtClose,
          };
        }
      }
    } else if (inflated) {
      const repairedFees = repairInflatedSegmentFees(seg.feesEarnedUsd, seg.startUsd);
      const feeReturnPct = pctFromUsdDelta(repairedFees, seg.startUsd);
      const days = daysBetween(seg.startedAt, seg.endedAt);
      const feeApr = feeReturnPct !== null ? annualizeFeePct(feeReturnPct, days) : null;
      fixedCount += 1;
      nextSeg = {
        ...seg,
        feesEarnedUsd: repairedFees,
        feeReturnPct,
        feeApr,
      };
    }

    if (nextSeg.feesEarnedUsd) {
      chainFeesCollected = addUsd(chainFeesCollected, nextSeg.feesEarnedUsd);
    }
    return nextSeg;
  });

  if (fixedCount === 0) {
    return { automation, fixedCount: 0 };
  }

  return {
    automation: {
      ...automation,
      positionChain: serializeChain({
        ...chain,
        chainFeesCollectedUsd: chainFeesCollected,
        segments,
      }),
    },
    fixedCount,
  };
}

/** Drop closed rebalance segments with ~$0 start/end (failed empty mint retries). */
export function pruneFailedRebalanceZeroSegments(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const chain = parseChain(automation.positionChain);
  if (!chain) return automation;

  const segments = chain.segments.filter((seg) => {
    if (seg.endedAt === null) return true;
    if (seg.closeReason !== "rebalance" && seg.closeReason !== "manual_rebalance") return true;
    const startN = usdRationalToNumber(seg.startUsd);
    const endN = usdRationalToNumber(seg.endUsd);
    const zeroStart = startN === null || startN < 0.01;
    const zeroEnd = endN === null || endN < 0.01;
    return !(zeroStart && zeroEnd);
  });

  if (segments.length === chain.segments.length) return automation;
  return {
    ...automation,
    positionChain: serializeChain({ ...chain, segments }),
  };
}

export function mergeAutomationOnPatch(params: {
  existing: Record<string, unknown> | null;
  incoming: Record<string, unknown>;
  chainId: number;
  nftTokenId: string;
}): Record<string, unknown> {
  const prev = params.existing ?? {};
  const prevAuto = parseAutoRebalanceSettings(prev);
  const mergedAutoRebalance: Record<string, unknown> = {
    ...(asRecord(prev.autoRebalance) ?? {}),
    ...(asRecord(params.incoming.autoRebalance) ?? {}),
  };
  // Disabling auto-rebalance must also disable fee reinvest (reinvest depends on auto-rebalance),
  // otherwise the PATCH is rejected by the reinvest guard and the toggle appears stuck "on".
  if (mergedAutoRebalance.enabled === false) {
    const reinvest = asRecord(mergedAutoRebalance.reinvest);
    if (reinvest) {
      mergedAutoRebalance.reinvest = { ...reinvest, enabled: false };
    }
  }
  const merged: Record<string, unknown> = {
    ...prev,
    ...params.incoming,
    autoRebalance: mergedAutoRebalance,
    syncSnapshot: params.incoming.syncSnapshot ?? prev.syncSnapshot,
  };

  const nextAuto = parseAutoRebalanceSettings(merged);
  const clamped = clampAutoRebalanceBufferSettings({
    bufferTicks: nextAuto.bufferTicks,
    bufferInsideEnabled: nextAuto.bufferInsideEnabled,
    ticksBelowPrice: nextAuto.ticksBelowPrice,
    ticksAbovePrice: nextAuto.ticksAbovePrice,
  });
  if (clamped.bufferTicks !== nextAuto.bufferTicks) {
    merged.autoRebalance = {
      ...(merged.autoRebalance as Record<string, unknown>),
      bufferTicks: clamped.bufferTicks,
    };
  }

  const nextAutoAfterClamp = parseAutoRebalanceSettings(merged);
  if (!prevAuto.enabled && nextAutoAfterClamp.enabled) {
    return capturePerformanceOnAutoEnable({
      automation: clearNftTrackingDriftFlags(merged),
      chainId: params.chainId,
      nftTokenId: params.nftTokenId,
    });
  }
  return merged;
}

/** @internal exported for tests */
export {
  parseBaseline,
  parseChain,
  parseLedger,
  serializeChain,
};
