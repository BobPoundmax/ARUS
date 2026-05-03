import test from "node:test";
import assert from "node:assert/strict";
import {
  enqueueAutoRebalanceSyncJobs,
  hasPendingSyncForPosition,
  runWorkerTick,
  workerTickDeps,
} from "../src/worker/runTick.ts";
import { createTickMemoryDb, type MemJob, type MemPos, type MemWallet } from "./tickMemoryDb.ts";

const baseAuto = {
  enabled: true,
  bufferTicks: 10,
  ticksBelowPrice: 60,
  ticksAbovePrice: 60,
  preMintSwapMode: "heuristic" as const,
};

const PID1 = "11111111-1111-1111-1111-111111111111";
const PID2 = "22222222-2222-2222-2222-222222222222";
const PID3 = "33333333-3333-3333-3333-333333333333";
const UID1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const JOB_UNSUPPORTED = "44444444-4444-4444-4444-444444444444";
const JOB_REBAL = "55555555-5555-5555-5555-555555555555";
const JOB_SYNC = "66666666-6666-6666-6666-666666666666";
const WID1 = "77777777-7777-7777-7777-777777777777";

test("hasPendingSyncForPosition reflects pending sync jobs", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [{ id: "job-sync-1" }],
              };
            },
          };
        },
      };
    },
  } as unknown as import("../src/db/client.js").Db;
  assert.equal(await hasPendingSyncForPosition(db, PID1), true);
});

test("hasPendingSyncForPosition is false when no matching job", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [],
              };
            },
          };
        },
      };
    },
  } as unknown as import("../src/db/client.js").Db;
  assert.equal(await hasPendingSyncForPosition(db, PID1), false);
});

test("enqueueAutoRebalanceSyncJobs inserts only enabled active positions and dedupes", async () => {
  const positions: MemPos[] = [
    {
      id: PID1,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "1",
      status: "active",
      automation: { autoRebalance: baseAuto },
    },
    {
      id: PID2,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "2",
      status: "active",
      automation: { autoRebalance: { ...baseAuto, enabled: false } },
    },
    {
      id: PID3,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "3",
      status: "closed",
      automation: { autoRebalance: baseAuto },
    },
  ];
  const db = createTickMemoryDb({ positions, jobs: [] });
  const n = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n, 1);
  assert.equal(db._state.jobs.length, 1);
  assert.equal(db._state.jobs[0]!.type, "sync");
  assert.equal(db._state.jobs[0]!.positionId, PID1);

  const n2 = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n2, 0);
  assert.equal(db._state.jobs.length, 1);
});

test("runWorkerTick: unsupported job keeps pending and increments attempts", async () => {
  const job: MemJob = {
    id: JOB_UNSUPPORTED,
    type: "unsupported",
    positionId: null,
    userId: UID1,
    status: "pending",
    runAfter: new Date(0),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [], jobs: [job] });
  const out = await runWorkerTick(db, {} as never, { skipEnqueueAutoRebalanceSyncJobs: true });
  assert.equal(out.processed, 0); // unsupported job type does not count toward processed
  const j = db._state.jobs.find((x) => x.id === JOB_UNSUPPORTED);
  assert.ok(j);
  assert.equal(j!.status, "pending");
  assert.equal(j!.attempts, 1);
  assert.equal(j!.lastError, "unsupported job type in MVP stub");
});

test("runWorkerTick: rebalance without PK marks job failed without retries", async () => {
  const automation = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 220,
      tickSpacing: 5,
    },
  };
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation,
  };
  const rebalanceJob: MemJob = {
    id: JOB_REBAL,
    type: "rebalance",
    positionId: PID1,
    userId: UID1,
    status: "pending",
    runAfter: new Date(0),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [] });
  const out = await runWorkerTick(db, {} as never, { skipEnqueueAutoRebalanceSyncJobs: true });
  assert.equal(out.processed, 1);
  const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
  assert.equal(j!.status, "failed");
  assert.equal(j!.attempts, 5);
  assert.equal(j!.lastError, "pk_wallet_required");
});

test("runWorkerTick: two batches — sync enqueues rebalance then rebalance completes same tick", async () => {
  const automationBefore = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      tickSpacing: 5,
    },
  };
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation: automationBefore,
  };
  const syncJob: MemJob = {
    id: JOB_SYNC,
    type: "sync",
    positionId: PID1,
    userId: UID1,
    status: "pending",
    runAfter: new Date(0),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const wallet: MemWallet = {
    id: WID1,
    userId: UID1,
    mode: "pk",
    executorAddress: "0x0000000000000000000000000000000000000001",
    encPayload: "enc",
    revokedAt: null,
    createdAt: new Date(),
  };

  const db = createTickMemoryDb({ positions: [position], jobs: [syncJob], wallets: [wallet] });

  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: baseAuto,
        syncSnapshot: {
          tickLower: 100,
          tickUpper: 200,
          poolTick: 220,
          tickSpacing: 5,
        },
      };
    }
  };
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalanceTxCalls = async () => ({ calls: [] });
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  workerTickDeps.getWalletClient = () =>
    ({
      sendTransaction: async () => "0x" + "aa".repeat(32),
    }) as ReturnType<(typeof workerTickDeps)["getWalletClient"]>;

  try {
    const out = await runWorkerTick(db, { PK_ENCRYPTION_KEY: "x".repeat(32) } as never, {
      skipEnqueueAutoRebalanceSyncJobs: true,
    });
    assert.ok(out.processed >= 2);
    const syncDone = db._state.jobs.find((j) => j.id === JOB_SYNC);
    assert.equal(syncDone?.status, "completed");
    const reb = db._state.jobs.find((j) => j.type === "rebalance");
    assert.ok(reb);
    assert.equal(reb!.status, "completed");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});
