import test from "node:test";
import assert from "node:assert/strict";
import {
  archivePosition,
  stopPositionRecovery,
} from "../src/services/rebalance/positionLifecycleService.ts";

const positionId = "11111111-1111-1111-1111-111111111111";
const userId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

const baseAutomation = {
  autoRebalance: {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: true,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic",
  },
  recoveryPending: true,
  rebalanceInFlight: true,
  pendingRebalanceCloseReason: "rebalance",
  syncSnapshot: { liquidity: "0" },
};

function createLifecycleDb(initial: {
  status: string;
  automation: Record<string, unknown>;
}) {
  const state = {
    position: {
      id: positionId,
      userId,
      status: initial.status,
      automation: initial.automation,
    },
    jobs: [
      {
        id: "job-sync",
        type: "sync",
        positionId,
        status: "pending",
      },
      {
        id: "job-rebalance",
        type: "rebalance",
        positionId,
        status: "running",
      },
    ] as Array<Record<string, unknown>>,
  };

  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [state.position],
              };
            },
          };
        },
      };
    },
    update(table: { _: { name?: string } } | unknown) {
      return {
        set(vals: Record<string, unknown>) {
          return {
            where() {
              const isJobUpdate = vals.lastError === "cancelled_by_user";
              if (isJobUpdate) {
                for (const job of state.jobs) {
                  if (
                    job.positionId === positionId &&
                    (job.status === "pending" || job.status === "running")
                  ) {
                    job.status = "dead";
                    job.lastError = vals.lastError;
                  }
                }
              } else {
                if (vals.status) state.position.status = vals.status as string;
                if (vals.automation) {
                  state.position.automation = vals.automation as Record<string, unknown>;
                }
              }
              return Promise.resolve();
            },
          };
        },
      };
    },
    _state: state,
  } as unknown as import("../src/db/client.js").Db;

  return db;
}

test("stopPositionRecovery disables auto-rebalance and cancels jobs", async () => {
  const db = createLifecycleDb({ status: "active", automation: { ...baseAutomation } });
  await stopPositionRecovery(db, positionId, userId);

  const pos = db._state.position;
  assert.equal(pos.status, "closed");
  assert.equal((pos.automation as Record<string, unknown>).recoveryPending, undefined);
  assert.equal((pos.automation.autoRebalance as { enabled: boolean }).enabled, false);
  assert.ok((pos.automation as Record<string, unknown>).recoveryAbandonedAt);
  assert.equal((pos.automation as Record<string, unknown>).rebalanceInFlight, undefined);

  for (const job of db._state.jobs) {
    assert.equal(job.status, "dead");
  }
});

test("archivePosition hides chain history but keeps position row visible", async () => {
  const db = createLifecycleDb({
    status: "closed",
    automation: {
      ...baseAutomation,
      positionChain: {
        chainStartedAt: "2025-01-01T00:00:00.000Z",
        chainStartUsd: null,
        segments: [
          {
            nftTokenId: "1",
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: null,
            startUsd: null,
            endUsd: null,
            feesEarnedUsd: null,
            ilPctAtClose: null,
            valueChangePctAtClose: null,
            closeSyncSnapshot: null,
            feeReturnPct: null,
            feeApr: null,
            closeReason: null,
          },
        ],
      },
    },
  });

  await archivePosition(db, positionId, userId);

  const pos = db._state.position;
  assert.equal(pos.status, "closed");
  assert.ok((pos.automation as Record<string, unknown>).recoveryArchivedAt);
  assert.equal((pos.automation as Record<string, unknown>).positionChain, undefined);
  assert.ok(Array.isArray((pos.automation as Record<string, unknown>).archivedChainSegments));

  for (const job of db._state.jobs) {
    assert.equal(job.status, "dead");
  }
});

test("archivePosition serializes archived chain segments for JSON storage", async () => {
  const db = createLifecycleDb({
    status: "closed",
    automation: {
      ...baseAutomation,
      positionChain: {
        chainStartedAt: "2025-01-01T00:00:00.000Z",
        chainStartUsd: { num: "11447", den: "100" },
        chainFeesCollectedUsd: { num: "0", den: "1" },
        segments: [
          {
            nftTokenId: "100",
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: "2025-01-02T00:00:00.000Z",
            startUsd: { num: "11447", den: "100" },
            endUsd: { num: "11000", den: "100" },
            feesEarnedUsd: { num: "175", den: "100" },
            closeReason: "rebalance",
          },
        ],
      },
    },
  });

  await archivePosition(db, positionId, userId);

  assert.doesNotThrow(() => JSON.stringify(db._state.position.automation));
  const archived = (db._state.position.automation as Record<string, unknown>)
    .archivedChainSegments as unknown[];
  const seg = archived[0] as Record<string, unknown>;
  assert.equal((seg.startUsd as { num: string }).num, "11447");
});
