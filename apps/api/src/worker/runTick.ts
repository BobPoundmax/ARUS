import { and, eq, lte } from "drizzle-orm";
import { jobs } from "../db/schema.js";
import type { Db } from "../db/client.js";

/** One cron or poll pass: claim pending jobs and run sync stubs. */
export async function runWorkerTick(db: Db): Promise<{ processed: number }> {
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
