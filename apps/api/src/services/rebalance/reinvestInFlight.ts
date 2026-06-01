import { and, eq, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";

export function isReinvestInFlightAutomation(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return (automation as Record<string, unknown>).reinvestInFlight === true;
}

export function markReinvestInFlight(automation: Record<string, unknown>): Record<string, unknown> {
  return { ...automation, reinvestInFlight: true };
}

export function clearReinvestInFlight(automation: Record<string, unknown>): Record<string, unknown> {
  const next = { ...automation };
  delete next.reinvestInFlight;
  return next;
}

export async function hasPendingReinvestJob(db: Db, positionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, "reinvest"),
        eq(jobs.positionId, positionId),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function finalizeReinvestInFlightFlags(db: Db, positionId: string): Promise<void> {
  const [p] = await db
    .select({ automation: positions.automation })
    .from(positions)
    .where(eq(positions.id, positionId))
    .limit(1);
  if (!p?.automation || typeof p.automation !== "object") return;
  const automation = p.automation as Record<string, unknown>;
  if (!isReinvestInFlightAutomation(automation)) return;
  await db
    .update(positions)
    .set({ automation: clearReinvestInFlight(automation) })
    .where(eq(positions.id, positionId));
}
