import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";
import { assertAutoRebalanceSlotAvailable } from "../../billing/subscriptionSlots.js";
import { parseChain } from "../positionPerformanceService.js";
import {
  clearRebalanceInFlight,
  hasPendingRebalanceJob,
  markRebalanceInFlight,
} from "./rebalanceInFlight.js";
import { clearRecoveryPending, markRecoveryPending, syncSnapshotFromAutomation } from "./rebalanceRecovery.js";
import { stampSegmentCloseFromAutomation, stampActiveSegmentExitInterimMetrics } from "../positionPerformanceService.js";
import { mergeRebalanceSagaPayload, computeExitProceedsFromAutomation, exitProceedsToSagaStrings } from "../../worker/rebalanceSaga.js";
import { isAutoRebalanceConfigValid, parseAutoRebalanceSettings } from "../uniswap/autoRebalance.js";

function asAutomationRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function disableAutoRebalance(automation: Record<string, unknown>): Record<string, unknown> {
  const ar = automation.autoRebalance;
  if (!ar || typeof ar !== "object") return automation;
  return {
    ...automation,
    autoRebalance: {
      ...(ar as Record<string, unknown>),
      enabled: false,
    },
  };
}

function enableAutoRebalance(automation: Record<string, unknown>): Record<string, unknown> {
  const ar = automation.autoRebalance;
  const base = ar && typeof ar === "object" ? (ar as Record<string, unknown>) : {};
  return {
    ...automation,
    autoRebalance: {
      ...base,
      enabled: true,
    },
  };
}

function movePositionChainToArchived(automation: Record<string, unknown>): Record<string, unknown> {
  const chain = parseChain(automation.positionChain);
  if (!chain || chain.segments.length === 0) {
    const next = { ...automation };
    delete next.positionChain;
    return next;
  }
  const archived = Array.isArray(automation.archivedChainSegments)
    ? [...(automation.archivedChainSegments as unknown[])]
    : [];
  archived.push(...chain.segments);
  const next: Record<string, unknown> = { ...automation, archivedChainSegments: archived };
  delete next.positionChain;
  return next;
}

async function cancelPendingJobsForPosition(
  db: Db,
  positionId: string,
  types: readonly string[],
): Promise<void> {
  await db
    .update(jobs)
    .set({
      status: "dead",
      lastError: "cancelled_by_user",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(jobs.positionId, positionId),
        inArray(jobs.type, [...types]),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    );
}

async function loadOwnedPosition(
  db: Db,
  userId: string,
  positionId: string,
): Promise<(typeof positions.$inferSelect) | null> {
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, positionId), eq(positions.userId, userId)))
    .limit(1);
  return p ?? null;
}

export async function stopPositionRecovery(
  db: Db,
  positionId: string,
  userId: string,
): Promise<void> {
  const p = await loadOwnedPosition(db, userId, positionId);
  if (!p) throw new Error("not_found");

  const now = new Date().toISOString();
  let automation = asAutomationRecord(p.automation);
  automation = disableAutoRebalance(automation);
  automation = clearRecoveryPending(automation);
  automation = clearRebalanceInFlight(automation);
  automation = {
    ...automation,
    recoveryAbandonedAt: now,
  };

  await db
    .update(positions)
    .set({
      status: "closed",
      automation,
    })
    .where(eq(positions.id, positionId));

  await cancelPendingJobsForPosition(db, positionId, ["rebalance", "sync"]);
}

export async function archivePosition(
  db: Db,
  positionId: string,
  userId: string,
): Promise<void> {
  const p = await loadOwnedPosition(db, userId, positionId);
  if (!p) throw new Error("not_found");

  const now = new Date().toISOString();
  let automation = asAutomationRecord(p.automation);
  automation = disableAutoRebalance(automation);
  automation = clearRecoveryPending(automation);
  automation = clearRebalanceInFlight(automation);
  automation = movePositionChainToArchived(automation);
  automation = {
    ...automation,
    recoveryArchivedAt: now,
  };

  await db
    .update(positions)
    .set({
      status: "archived",
      automation,
    })
    .where(eq(positions.id, positionId));

  await cancelPendingJobsForPosition(db, positionId, ["rebalance", "sync", "reinvest"]);
}

export async function retryPositionRecovery(
  db: Db,
  positionId: string,
  userId: string,
): Promise<boolean> {
  const p = await loadOwnedPosition(db, userId, positionId);
  if (!p) throw new Error("not_found");

  let automation = asAutomationRecord(p.automation);
  const syncRecord = syncSnapshotFromAutomation(automation);
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "d2f0b0" },
    body: JSON.stringify({
      sessionId: "d2f0b0",
      location: "positionLifecycleService.ts:retryPositionRecovery",
      message: "retry_start",
      data: {
        positionId,
        nftTokenId: p.nftTokenId,
        status: p.status,
        autoEnabled: parseAutoRebalanceSettings(automation).enabled,
        recoveryAbandonedAt: automation.recoveryAbandonedAt ?? null,
        recoveryPending: automation.recoveryPending === true,
        liquidity: syncRecord ? String(syncRecord.liquidity ?? "null") : null,
      },
      hypothesisId: "H3",
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

  const statusLower = p.status.trim().toLowerCase();
  if (statusLower === "archived") throw new Error("position_archived");

  if (await hasPendingRebalanceJob(db, positionId)) return true;

  delete automation.recoveryAbandonedAt;
  delete automation.recoveryArchivedAt;

  const auto = parseAutoRebalanceSettings(automation);
  if (!auto.enabled) {
    await assertAutoRebalanceSlotAvailable(db, userId, positionId);
    automation = enableAutoRebalance(automation);
  }

  if (!isAutoRebalanceConfigValid(parseAutoRebalanceSettings(automation))) {
    throw new Error("recovery_not_eligible");
  }

  let nextAutomation = stampSegmentCloseFromAutomation(automation) ?? automation;
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");
  nextAutomation = markRecoveryPending(nextAutomation);
  nextAutomation = stampActiveSegmentExitInterimMetrics(nextAutomation, { chainId: p.chainId });

  if (statusLower === "closed") {
    await db
      .update(positions)
      .set({ status: "active", automation: nextAutomation })
      .where(eq(positions.id, positionId));
  } else {
    await db
      .update(positions)
      .set({ automation: nextAutomation })
      .where(eq(positions.id, positionId));
  }

  const exitProceeds = computeExitProceedsFromAutomation(nextAutomation);
  const payload = mergeRebalanceSagaPayload({ source: "recovery" }, {
    stage: "tail",
    ...(exitProceeds ? exitProceedsToSagaStrings(exitProceeds) : {}),
  });
  await db.insert(jobs).values({
    type: "rebalance",
    positionId,
    userId,
    status: "pending",
    runAfter: new Date(),
    payload,
  });
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "d2f0b0" },
    body: JSON.stringify({
      sessionId: "d2f0b0",
      location: "positionLifecycleService.ts:retryPositionRecovery",
      message: "retry_job_inserted",
      data: { positionId, nftTokenId: p.nftTokenId, statusAfter: statusLower === "closed" ? "active" : p.status },
      hypothesisId: "H3",
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  return true;
}
