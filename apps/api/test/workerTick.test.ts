import test from "node:test";
import assert from "node:assert/strict";
import { runWorkerTick } from "../src/worker/runTick.ts";

function makeFakeDb(pendingJobs: any[]) {
  const updateSets: any[] = [];

  return {
    update: () => ({
      set: (values: any) => ({
        where: async () => {
          updateSets.push(values);
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => pendingJobs,
        }),
      }),
    }),
    __getUpdateSets: () => updateSets,
  };
}

test("runWorkerTick: unsupported job keeps pending and increments attempts", async () => {
  const job = {
    id: "job1",
    type: "unsupported",
    positionId: null,
    userId: "user1",
    status: "pending",
    runAfter: new Date(),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
  };

  const db = makeFakeDb([job]) as any;
  const env = {} as any;

  const out = await runWorkerTick(db, env);
  assert.equal(out.processed, 0);

  const sets = db.__getUpdateSets() as any[];
  // 1) set to running
  // 2) then set pending + attempts + lastError for unsupported MVP stub
  assert.ok(
    sets.some(
      (s) => s.status === "pending" && s.attempts === 1 && s.lastError === "unsupported job type in MVP stub",
    ),
  );
});

