import test from "node:test";
import assert from "node:assert/strict";
import { runWorkerTick } from "../src/worker/runTick.ts";

function makeFakeDb(pendingJobs: any[]) {
  const updateSets: any[] = [];
  let pendingSelectCalls = 0;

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
          limit: async () => {
            pendingSelectCalls += 1;
            // runWorkerTick runs two batches; second pass must see no pending work
            return pendingSelectCalls === 1 ? pendingJobs : [];
          },
        }),
      }),
    }),
    __getUpdateSets: () => updateSets,
  };
}

test("runWorkerTick: unsupported job keeps pending and increments attempts", async () => {
  const job = {
    id: "33333333-3333-3333-3333-333333333333",
    type: "unsupported",
    positionId: null,
    userId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    status: "pending",
    runAfter: new Date(),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
  };

  const db = makeFakeDb([job]) as any;
  const env = {} as any;

  const out = await runWorkerTick(db, env, { skipEnqueueAutoRebalanceSyncJobs: true });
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

