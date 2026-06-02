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
import { liquidityBigIntFromSyncSnapshot } from "../uniswap/rebalanceCalls.js";
import { stampSegmentCloseFromAutomation, stampActiveSegmentExitInterimMetrics } from "../positionPerformanceService.js";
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

// #region agent log
function agentRecoveryLog(
  location: string,
  message: string,
  data: Record<string, unknown>,
  hypothesisId: string,
): void {
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "d2f0b0" },
    body: JSON.stringify({
      sessionId: "d2f0b0",
      location,
      message,
      data,
      hypothesisId,
      timestamp: Date.now(),
    }),
  }).catch(() => {});
}

export function buildRecoveryDiagnostics(
  automation: Record<string, unknown>,
  status: string,
  syncSnapshot: Record<string, unknown> | null,
  extras?: Record<string, unknown>,
): Record<string, unknown> {
  const auto = parseAutoRebalanceSettings(automation);
  const sync = syncSnapshot ?? syncSnapshotFromAutomation(automation);
  const hasPending = extras?.hasPendingRebalanceJob === true;
  return {
    ...extras,
    status,
    autoEnabled: auto.enabled,
    configValid: isAutoRebalanceConfigValid(auto),
    recoveryPending: automation.recoveryPending === true,
    recoveryAbandonedAt: automation.recoveryAbandonedAt ?? null,
    recoveryArchivedAt: automation.recoveryArchivedAt ?? null,
    rebalanceInFlight: isRebalanceInFlightAutomation(automation),
    liquidity: liquidityBigIntFromSyncSnapshot(sync).toString(),
    eligible: isRecoveryEligible(automation, status, sync),
    needsRecovery: isRecoveryEligible(automation, status, sync) && !hasPending,
    hasPendingRebalanceJob: hasPending,
  };
}
// #endregion

export function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  if (!automation || typeof automation !== "object") return null;
  const sync = (automation as Record<string, unknown>).syncSnapshot;
  return sync && typeof sync === "object" ? (sync as Record<string, unknown>) : null;
}

export function isRecoveryAbandonedOrArchived(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  return Boolean(record.recoveryAbandonedAt || record.recoveryArchivedAt);
}

/** Position row excluded from automation, discover protection, and sync enqueue. */
export function isPositionLifecycleTerminated(
  status: string,
  automation: unknown,
): boolean {
  const st = status.trim().toLowerCase();
  if (st === "archived") return true;
  return isRecoveryAbandonedOrArchived(automation);
}

export function markRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  return { ...automation, recoveryPending: true };
}

export function clearRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  const next = { ...automation };
  delete next.recoveryPending;
  return next;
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
  if (isRecoveryAbandonedOrArchived(automation)) return false;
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
  if (isRecoveryAbandonedOrArchived(record)) return false;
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

  if (
    !needsRebalanceRecovery({
      auto,
      automation: automationRecord,
      syncSnapshot: syncRecord,
      positionStatus: params.status,
      hasPendingRebalanceJob: pendingJob,
    })
  ) {
    // #region agent log
    agentRecoveryLog(
      "rebalanceRecovery.ts:enqueueRebalanceRecoveryIfNeeded",
      "recovery_skipped",
      buildRecoveryDiagnostics(automationRecord, params.status, syncRecord, {
        positionId: params.positionId,
        hasPendingRebalanceJob: pendingJob,
      }),
      "H1",
    );
    // #endregion
    return false;
  }

  // #region agent log
  agentRecoveryLog(
    "rebalanceRecovery.ts:enqueueRebalanceRecoveryIfNeeded",
    "recovery_enqueued",
    buildRecoveryDiagnostics(automationRecord, params.status, syncRecord, {
      positionId: params.positionId,
      hasPendingRebalanceJob: pendingJob,
    }),
    "H4",
  );
  // #endregion

  let nextAutomation = stampSegmentCloseFromAutomation(automationRecord) ?? automationRecord;
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");
  nextAutomation = markRecoveryPending(nextAutomation);
  nextAutomation = stampActiveSegmentExitInterimMetrics(nextAutomation, { chainId: params.chainId });

  const statusLower = params.status.trim().toLowerCase();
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

  const exitProceeds = computeExitProceedsFromAutomation(nextAutomation);
  const payload = mergeRebalanceSagaPayload({ source: "recovery" }, {
    stage: "tail",
    ...(exitProceeds ? exitProceedsToSagaStrings(exitProceeds) : {}),
  });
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
  if (isRecoveryAbandonedOrArchived(automation)) {
    return false;
  }
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRecoveryEligible(record, status)) return true;
  return positionHasAutoRebalanceEnabled(automation);
}

export { clearRebalanceInFlight };
