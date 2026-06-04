import { and, eq, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";
import {
  isAutoRebalanceConfigValid,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
  shouldTriggerAutoRebalance,
  type AutoRebalanceSettings,
} from "../uniswap/autoRebalance.js";
import { syncAmountsFromRecord } from "@arus/domain";
import { liquidityBigIntFromSyncSnapshot } from "../uniswap/rebalanceCalls.js";
import {
  stampSegmentCloseFromAutomation,
  stampActiveSegmentExitInterimMetrics,
  parseChain,
} from "../positionPerformanceService.js";
import {
  clearRebalanceInFlight,
  hasPendingRebalanceJob,
  isRebalanceInFlightAutomation,
  markRebalanceInFlight,
} from "./rebalanceInFlight.js";
import {
  computeExitProceedsFromAutomation,
  exitProceedsToSagaStrings,
  mergeRebalanceSagaPayload,
} from "../../worker/rebalanceSaga.js";
import type { RebalanceSagaV1 } from "../../worker/rebalanceSaga.js";

export function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  if (!automation || typeof automation !== "object") return null;
  const sync = (automation as Record<string, unknown>).syncSnapshot;
  return sync && typeof sync === "object" ? (sync as Record<string, unknown>) : null;
}

export function isRecoveryAbandoned(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return Boolean((automation as Record<string, unknown>).recoveryAbandonedAt);
}

/** User hid chain history from the UI; position row may stay active/closed on-chain. */
export function isChainHistoryHiddenByUser(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return Boolean((automation as Record<string, unknown>).recoveryArchivedAt);
}

/** @deprecated Use isRecoveryAbandoned or isChainHistoryHiddenByUser */
export function isRecoveryAbandonedOrArchived(automation: unknown): boolean {
  return isRecoveryAbandoned(automation) || isChainHistoryHiddenByUser(automation);
}

/** Position row excluded from automation, discover protection, and sync enqueue. */
export function isPositionLifecycleTerminated(
  status: string,
  automation: unknown,
): boolean {
  const st = status.trim().toLowerCase();
  if (st === "archived") return true;
  return isRecoveryAbandoned(automation);
}

export function markRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  return { ...automation, recoveryPending: true };
}

export function clearRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  const next = { ...automation };
  delete next.recoveryPending;
  delete next.recoveryFailedAttempts;
  return next;
}

/** Max completed recovery rebalance jobs that still leave NFT empty before auto-abandon. */
export const RECOVERY_MAX_TAIL_FAILURES = 5;

export function incrementRecoveryFailure(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const prev =
    typeof automation.recoveryFailedAttempts === "number" &&
    Number.isFinite(automation.recoveryFailedAttempts)
      ? automation.recoveryFailedAttempts
      : 0;
  return { ...markRecoveryPending(automation), recoveryFailedAttempts: prev + 1 };
}

export function markAutomationAfterManualClose(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const now = new Date().toISOString();
  let next = clearRecoveryPending(automation);
  next = clearRebalanceInFlight(next);
  const ar = next.autoRebalance;
  if (ar && typeof ar === "object") {
    next = {
      ...next,
      autoRebalance: { ...(ar as Record<string, unknown>), enabled: false },
    };
  }
  return { ...next, recoveryAbandonedAt: now };
}

export function abandonRecoveryAfterMaxFailures(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const now = new Date().toISOString();
  let next = markAutomationAfterManualClose(automation);
  return { ...next, recoveryAbandonedAt: now };
}

/**
 * Discover may reactivate closed/inactive rows only while mid-rebalance recovery is active.
 */
export function shouldDiscoverReopenClosedRow(
  status: string,
  automation: unknown,
): boolean {
  if (isPositionLifecycleTerminated(status, automation)) return false;
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRebalanceInFlightAutomation(automation)) return true;
  if (record.recoveryPending === true) return true;
  return false;
}

/**
 * Whether automatic recovery / worker tail mint should run for this row.
 * Closed rows recover only when explicitly flagged (mid-rebalance or user retry).
 */
export function isRecoveryEligible(
  automation: Record<string, unknown>,
  status: string,
  syncSnapshot?: Record<string, unknown> | null,
): boolean {
  if (isRecoveryAbandoned(automation)) return false;
  const auto = parseAutoRebalanceSettings(automation);
  if (!isAutoRebalanceConfigValid(auto)) return false;

  if (isRebalanceInFlightAutomation(automation)) return true;
  if (automation.recoveryPending === true) return true;

  const st = status.trim().toLowerCase();
  if (st === "closed" || st === "archived") return false;

  const sync = syncSnapshot ?? syncSnapshotFromAutomation(automation);
  return liquidityBigIntFromSyncSnapshot(sync) === 0n;
}

/** Whether a closed row should receive periodic auto-rebalance sync jobs. */
export function shouldEnqueueClosedPositionForSync(
  automation: unknown,
  status: string,
): boolean {
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRecoveryAbandoned(record)) return false;
  if (!parseAutoRebalanceSettings(record).enabled) return false;
  if (isRebalanceInFlightAutomation(record)) return true;
  return record.recoveryPending === true;
}

export function needsRebalanceRecovery(params: {
  auto: AutoRebalanceSettings;
  automation: Record<string, unknown>;
  syncSnapshot: Record<string, unknown> | null;
  positionStatus: string;
  hasPendingRebalanceJob: boolean;
}): boolean {
  if (params.hasPendingRebalanceJob) return false;
  return isRecoveryEligible(params.automation, params.positionStatus, params.syncSnapshot);
}

/**
 * Only fresh exit-stage auto jobs with no on-chain progress may be cancelled when the trigger zone is gone.
 */
export function shouldCancelStaleAutoRebalanceJob(params: {
  saga: RebalanceSagaV1 | null;
  syncSnapshot: Record<string, unknown> | null;
  auto: AutoRebalanceSettings;
}): boolean {
  if (params.saga?.stage === "tail") return false;
  if (params.saga?.txHashes?.length) return false;
  if (params.syncSnapshot && liquidityBigIntFromSyncSnapshot(params.syncSnapshot) === 0n) {
    return false;
  }
  return !shouldTriggerAutoRebalance(params.auto, parseSyncSnapshot({ syncSnapshot: params.syncSnapshot }));
}

/** Freeze pre-exit snapshot only while liquidity remains or a prior snapshot exists. */
export function stampRecoveryCloseSnapshotIfNeeded(
  automation: Record<string, unknown>,
  chainId: number,
  syncRecord: Record<string, unknown> | null,
): Record<string, unknown> {
  const stillOpenOnChain = liquidityBigIntFromSyncSnapshot(syncRecord) > 0n;
  const activeSegment = parseChain(automation.positionChain)?.segments.find((s) => s.endedAt === null);
  if (stillOpenOnChain || activeSegment?.closeSyncSnapshot) {
    return stampSegmentCloseFromAutomation(automation, chainId) ?? automation;
  }
  return automation;
}

/** Stamp interim exit metrics only when the frozen snapshot still has principal. */
export function stampRecoveryInterimMetricsIfNeeded(
  automation: Record<string, unknown>,
  chainId: number,
): Record<string, unknown> {
  const active = parseChain(automation.positionChain)?.segments.find((s) => s.endedAt === null);
  if (!active?.closeSyncSnapshot) return automation;
  const closeSync = syncAmountsFromRecord(active.closeSyncSnapshot);
  if (closeSync.amount0 === 0n && closeSync.amount1 === 0n) return automation;
  return stampActiveSegmentExitInterimMetrics(automation, { chainId });
}

export async function enqueueRebalanceRecoveryIfNeeded(
  db: Db,
  params: {
    positionId: string;
    userId: string;
    status: string;
    chainId: number;
    automation: Record<string, unknown> | null;
  },
): Promise<boolean> {
  const automationRecord = params.automation ?? {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  const syncRecord = syncSnapshotFromAutomation(automationRecord);
  const pendingJob = await hasPendingRebalanceJob(db, params.positionId);

  const statusLower = params.status.trim().toLowerCase();
  if (
    statusLower === "closed" &&
    automationRecord.recoveryPending !== true &&
    !isRebalanceInFlightAutomation(automationRecord)
  ) {
    return false;
  }

  if (
    !needsRebalanceRecovery({
      auto,
      automation: automationRecord,
      syncSnapshot: syncRecord,
      positionStatus: params.status,
      hasPendingRebalanceJob: pendingJob,
    })
  ) {
    return false;
  }

  let nextAutomation = stampRecoveryCloseSnapshotIfNeeded(
    automationRecord,
    params.chainId,
    syncRecord,
  );
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");
  nextAutomation = markRecoveryPending(nextAutomation);
  nextAutomation = stampRecoveryInterimMetricsIfNeeded(nextAutomation, params.chainId);

  if (statusLower === "closed") {
    await db
      .update(positions)
      .set({ status: "active", automation: nextAutomation })
      .where(eq(positions.id, params.positionId));
  } else {
    await db
      .update(positions)
      .set({ automation: nextAutomation })
      .where(eq(positions.id, params.positionId));
  }

  const existing = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, "rebalance"),
        eq(jobs.positionId, params.positionId),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    )
    .limit(1);
  if (existing[0]) return true;

  // If the NFT still holds liquidity on-chain, recovery must run a full exit
  // before minting (worker resolves the real stage from a fresh chain read).
  // Only genuinely-exited positions (liquidity == 0) take the tail-only path.
  const stillOpenOnChain = liquidityBigIntFromSyncSnapshot(syncRecord) > 0n;
  const exitProceeds = stillOpenOnChain
    ? null
    : computeExitProceedsFromAutomation(nextAutomation);
  const payload = mergeRebalanceSagaPayload(
    { source: "recovery" },
    stillOpenOnChain
      ? { stage: "exit" }
      : { stage: "tail", ...(exitProceeds ? exitProceedsToSagaStrings(exitProceeds) : {}) },
  );
  await db.insert(jobs).values({
    type: "rebalance",
    positionId: params.positionId,
    userId: params.userId,
    status: "pending",
    runAfter: new Date(),
    payload,
  });
  return true;
}

export function positionHasAutoRebalanceEnabled(automation: unknown): boolean {
  return parseAutoRebalanceSettings(automation).enabled;
}

/** Discover must not close rows that are expected to be recreated by auto-rebalance recovery. */
export function isDiscoverProtectedOrphan(
  row: { status: string; automation: unknown; nftTokenId: string },
  ownedTokenIds: ReadonlySet<string>,
): boolean {
  if (isPositionLifecycleTerminated(row.status, row.automation)) return false;
  const automationRecord =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  const syncRecord = syncSnapshotFromAutomation(automationRecord);
  if (
    needsRebalanceRecovery({
      auto,
      automation: automationRecord,
      syncSnapshot: syncRecord,
      positionStatus: row.status,
      hasPendingRebalanceJob: false,
    })
  ) {
    return true;
  }
  const status = row.status.trim().toLowerCase();
  if (
    status !== "closed" &&
    isAutoRebalanceConfigValid(auto) &&
    !ownedTokenIds.has(row.nftTokenId)
  ) {
    return true;
  }
  return false;
}

/** Position is actively being recovered (worker or orphan awaiting mint link). */
export function isPositionRecovering(params: {
  automation: unknown;
  status: string;
  rebalanceInFlight: boolean;
  hasPendingRebalanceJob: boolean;
}): boolean {
  if (isPositionLifecycleTerminated(params.status, params.automation)) return false;
  if (params.rebalanceInFlight || params.hasPendingRebalanceJob) return true;
  const automationRecord =
    params.automation && typeof params.automation === "object"
      ? (params.automation as Record<string, unknown>)
      : {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  return needsRebalanceRecovery({
    auto,
    automation: automationRecord,
    syncSnapshot: syncSnapshotFromAutomation(automationRecord),
    positionStatus: params.status,
    hasPendingRebalanceJob: false,
  });
}

export function shouldIncludeClosedPositionInList(
  automation: unknown,
  status: string,
): boolean {
  const st = status.trim().toLowerCase();
  if (st === "archived") return false;
  if (isRecoveryAbandoned(automation)) {
    return false;
  }
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRecoveryEligible(record, status)) return true;
  return positionHasAutoRebalanceEnabled(automation);
}

export { clearRebalanceInFlight };
