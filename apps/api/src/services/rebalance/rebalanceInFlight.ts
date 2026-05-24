import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";

const IN_FLIGHT_JOB_STATUSES = ["pending", "running"] as const;

/** Position ids with a pending or running rebalance job. */
export async function getInFlightRebalancePositionIds(
  db: Db,
  params: { userId: string; chainId?: number; positionIds?: string[] },
): Promise<Set<string>> {
  const conditions = [
    eq(jobs.userId, params.userId),
    eq(jobs.type, "rebalance"),
    or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
  ];
  if (params.positionIds && params.positionIds.length > 0) {
    conditions.push(inArray(jobs.positionId, params.positionIds));
  }

  const rows = await db
    .select({ positionId: jobs.positionId })
    .from(jobs)
    .where(and(...conditions));

  const ids = new Set<string>();
  for (const row of rows) {
    if (row.positionId) ids.add(row.positionId);
  }
  return ids;
}

export async function hasPendingRebalanceJob(db: Db, positionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, "rebalance"),
        eq(jobs.positionId, positionId),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export function isRebalanceInFlightAutomation(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return (automation as Record<string, unknown>).rebalanceInFlight === true;
}

export function markRebalanceInFlight(
  automation: Record<string, unknown>,
  closeReason: "manual_rebalance" | "rebalance" = "manual_rebalance",
): Record<string, unknown> {
  return {
    ...automation,
    rebalanceInFlight: true,
    pendingRebalanceCloseReason: closeReason,
  };
}

export function clearRebalanceInFlight(automation: Record<string, unknown>): Record<string, unknown> {
  const next = { ...automation };
  delete next.rebalanceInFlight;
  delete next.pendingRebalanceCloseReason;
  return next;
}

export function readPendingRebalanceCloseReason(
  automation: Record<string, unknown>,
): "rebalance" | "manual_rebalance" | null {
  const v = automation.pendingRebalanceCloseReason;
  if (v === "manual_rebalance" || v === "rebalance") return v;
  return null;
}

/** Clear client/server in-flight markers after rebalance job terminal state (if sync did not already). */
export async function finalizeRebalanceInFlightFlags(db: Db, positionId: string): Promise<void> {
  const [p] = await db
    .select({ automation: positions.automation })
    .from(positions)
    .where(eq(positions.id, positionId))
    .limit(1);
  if (!p?.automation || typeof p.automation !== "object") return;
  const automation = p.automation as Record<string, unknown>;
  if (!isRebalanceInFlightAutomation(automation) && automation.pendingRebalanceCloseReason === undefined) {
    return;
  }
  await db
    .update(positions)
    .set({ automation: clearRebalanceInFlight(automation) })
    .where(eq(positions.id, positionId));
}
