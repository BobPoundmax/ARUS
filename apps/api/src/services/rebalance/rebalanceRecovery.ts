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
import { stampSegmentCloseFromAutomation } from "../positionPerformanceService.js";
import { hasPendingRebalanceJob, markRebalanceInFlight } from "./rebalanceInFlight.js";
import { mergeRebalanceSagaPayload } from "../../worker/rebalanceSaga.js";
import type { RebalanceSagaV1 } from "../../worker/rebalanceSaga.js";

export function needsRebalanceRecovery(params: {
  auto: AutoRebalanceSettings;
  syncSnapshot: Record<string, unknown> | null;
  positionStatus: string;
  hasPendingRebalanceJob: boolean;
}): boolean {
  if (!isAutoRebalanceConfigValid(params.auto)) return false;
  if (params.hasPendingRebalanceJob) return false;

  const status = params.positionStatus.trim().toLowerCase();
  if (status === "closed") return true;

  return liquidityBigIntFromSyncSnapshot(params.syncSnapshot) === 0n;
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
    automation: Record<string, unknown> | null;
  },
): Promise<boolean> {
  const automationRecord = params.automation ?? {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  const syncRecord =
    automationRecord.syncSnapshot && typeof automationRecord.syncSnapshot === "object"
      ? (automationRecord.syncSnapshot as Record<string, unknown>)
      : null;

  if (
    !needsRebalanceRecovery({
      auto,
      syncSnapshot: syncRecord,
      positionStatus: params.status,
      hasPendingRebalanceJob: await hasPendingRebalanceJob(db, params.positionId),
    })
  ) {
    return false;
  }

  let nextAutomation = stampSegmentCloseFromAutomation(automationRecord) ?? automationRecord;
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");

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

  const payload = mergeRebalanceSagaPayload({ source: "recovery" }, { stage: "tail" });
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

function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  if (!automation || typeof automation !== "object") return null;
  const sync = (automation as Record<string, unknown>).syncSnapshot;
  return sync && typeof sync === "object" ? (sync as Record<string, unknown>) : null;
}

/** Discover must not close rows that are expected to be recreated by auto-rebalance recovery. */
export function isDiscoverProtectedOrphan(
  row: { status: string; automation: unknown; nftTokenId: string },
  ownedTokenIds: ReadonlySet<string>,
): boolean {
  const auto = parseAutoRebalanceSettings(row.automation);
  const syncRecord = syncSnapshotFromAutomation(row.automation);
  if (
    needsRebalanceRecovery({
      auto,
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
  if (params.rebalanceInFlight || params.hasPendingRebalanceJob) return true;
  const auto = parseAutoRebalanceSettings(params.automation);
  return needsRebalanceRecovery({
    auto,
    syncSnapshot: syncSnapshotFromAutomation(params.automation),
    positionStatus: params.status,
    hasPendingRebalanceJob: false,
  });
}

export function shouldIncludeClosedPositionInList(automation: unknown): boolean {
  return positionHasAutoRebalanceEnabled(automation);
}
