import { and, eq, lte } from "drizzle-orm";
import { jobs, positions } from "../db/schema.js";
import type { Db } from "../db/client.js";
import type { Env } from "../lib/env.js";
import { syncPositionFromChain } from "../services/uniswap/syncPosition.js";

/** One cron or poll pass: claim pending jobs and run sync (on-chain read). */
export async function runWorkerTick(db: Db, env: Env): Promise<{ processed: number }> {
  const now = new Date();
  const pending = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.status, "pending"), lte(jobs.runAfter, now)))
    .limit(20);

  let processed = 0;
  for (const job of pending) {
    await db
      .update(jobs)
      .set({ status: "running", updatedAt: new Date() })
      .where(eq(jobs.id, job.id));

    try {
      if (job.type === "sync") {
        if (!job.positionId) {
          throw new Error("sync_job_missing_position_id");
        }
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) {
          throw new Error("position_not_found");
        }
        await syncPositionFromChain(db, env, p);
        await db
          .update(jobs)
          .set({
            status: "completed",
            updatedAt: new Date(),
            lastError: null,
          })
          .where(eq(jobs.id, job.id));
        processed += 1;
      } else {
        await db
          .update(jobs)
          .set({
            status: "pending",
            attempts: job.attempts + 1,
            lastError: "unsupported job type in MVP stub",
            updatedAt: new Date(),
          })
          .where(eq(jobs.id, job.id));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db
        .update(jobs)
        .set({
          status: job.attempts + 1 >= job.maxAttempts ? "dead" : "pending",
          attempts: job.attempts + 1,
          lastError: msg,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
    }
  }

  return { processed };
}
