import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";
import type { Env } from "../../lib/env.js";
import { assertAutoRebalanceSlotAvailable } from "../../billing/subscriptionSlots.js";
import { parseChain, serializeChain } from "../positionPerformanceService.js";
import {
  clearRebalanceInFlight,
  hasPendingRebalanceJob,
  markRebalanceInFlight,
} from "./rebalanceInFlight.js";
import {
  assessRecoveryTailPreflight,
  clearRecoveryPending,
  markAutomationAfterManualClose,
  markRecoveryPending,
  syncSnapshotFromAutomation,
  stampRecoveryCloseSnapshotIfNeeded,
  stampRecoveryInterimMetricsIfNeeded,
} from "./rebalanceRecovery.js";
import { fetchRecoveryWalletBalances } from "./recoveryWallet.js";
import {
  mergeRebalanceSagaPayload,
  computeExitProceedsFromAutomation,
  exitProceedsToSagaStrings,
} from "../../worker/rebalanceSaga.js";
import {
  isAutoRebalanceConfigValid,
  parseAutoRebalanceSettings,
} from "../uniswap/autoRebalance.js";
import { liquidityBigIntFromSyncSnapshot } from "../uniswap/rebalanceCalls.js";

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
  archived.push(...(serializeChain(chain).segments as unknown[]));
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

  let automation = markAutomationAfterManualClose(asAutomationRecord(p.automation), "user_stopped");
  automation = clearRebalanceInFlight(automation);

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

  const statusLower = p.status.trim().toLowerCase();
  const nextStatus =
    statusLower === "archived" || statusLower === "inactive" ? "active" : p.status;

  await db
    .update(positions)
    .set({
      status: nextStatus,
      automation,
    })
    .where(eq(positions.id, positionId));

  await cancelPendingJobsForPosition(db, positionId, ["rebalance", "sync", "reinvest"]);
}

export async function retryPositionRecovery(
  db: Db,
  env: Env,
  positionId: string,
  userId: string,
): Promise<boolean> {
  const p = await loadOwnedPosition(db, userId, positionId);
  if (!p) throw new Error("not_found");

  let automation = asAutomationRecord(p.automation);
  const syncRecord = syncSnapshotFromAutomation(automation);

  const statusLower = p.status.trim().toLowerCase();
  if (statusLower === "archived") throw new Error("position_archived");

  if (await hasPendingRebalanceJob(db, positionId)) return true;

  delete automation.recoveryAbandonedAt;
  delete automation.recoveryArchivedAt;
  delete automation.recoveryNotifiedAt;
  delete automation.recoveryTailAttempts;
  delete automation.recoveryFailedAttempts;
  delete automation.recoveryLastFailureReason;

  const auto = parseAutoRebalanceSettings(automation);
  if (!auto.enabled) {
    await assertAutoRebalanceSlotAvailable(db, userId, positionId);
    automation = enableAutoRebalance(automation);
  }

  if (!isAutoRebalanceConfigValid(parseAutoRebalanceSettings(automation))) {
    throw new Error("recovery_not_eligible");
  }

  const wallet = await fetchRecoveryWalletBalances(db, env, {
    userId,
    chainId: p.chainId,
    syncSnapshot: syncRecord,
  });
  const preflight = assessRecoveryTailPreflight({
    automation,
    syncSnapshot: syncRecord,
    wallet,
  });
  if (!preflight.ok) {
    throw new Error(
      preflight.reason === "insufficient_wallet"
        ? "recovery_insufficient_wallet"
        : "recovery_not_eligible",
    );
  }

  let nextAutomation = stampRecoveryCloseSnapshotIfNeeded(automation, p.chainId, syncRecord);
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");
  nextAutomation = markRecoveryPending(nextAutomation);
  nextAutomation = stampRecoveryInterimMetricsIfNeeded(nextAutomation, p.chainId);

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
    positionId,
    userId,
    status: "pending",
    runAfter: new Date(),
    payload,
  });
  return true;
}
