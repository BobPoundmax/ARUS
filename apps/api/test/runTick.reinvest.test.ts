import test from "node:test";
import assert from "node:assert/strict";
import type { Env } from "../src/lib/env.ts";
import { seedRegistryCacheForTests } from "../src/services/registry.ts";
import { createTickMemoryDb, type MemJob, type MemPos } from "./tickMemoryDb.ts";

seedRegistryCacheForTests({
  chainId: 8453,
  tokens: [
    {
      symbol: "USDC",
      address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      decimals: 6,
    },
    {
      symbol: "WETH",
      address: "0x4200000000000000000000000000000000000006",
      decimals: 18,
    },
  ],
});

const { runWorkerTick, workerTickDeps } = await import("../src/worker/runTick.ts");

const stubWorkerEnv = {
  WORKER_RETRY_BACKOFF_MS_BASE: 5000,
  WORKER_RETRY_BACKOFF_CAP_MS: 600_000,
  WORKER_GAS_BUMP_BPS_PER_ATTEMPT: 1000,
} as Env;

const baseAuto = {
  enabled: true,
  bufferTicks: 10,
  ticksBelowPrice: 60,
  ticksAbovePrice: 60,
  preMintSwapMode: "heuristic" as const,
  reinvest: { enabled: true, thresholdPct: 1 },
};

const PID1 = "11111111-1111-1111-1111-111111111111";
const UID1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const JOB_SYNC = "66666666-6666-6666-6666-666666666666";

const Q96 =
  "14614467034852101032872730522039888223787239703017855885183993609478489105909673545";

const inRangeSyncWithFees = {
  tickLower: 100,
  tickUpper: 200,
  poolTick: 150,
  tickSpacing: 5,
  liquidity: "1000",
  token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  token1: "0x4200000000000000000000000000000000000006",
  fee: 500,
  amount0: "2000000",
  amount1: "1000000000000000000",
  uncollectedFees0: "10000000000000000",
  uncollectedFees1: "20000",
  sqrtPriceX96: Q96,
};

test("runWorkerTick: sync enqueues reinvest when in range and fees meet threshold", async () => {
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation: {
      autoRebalance: baseAuto,
      syncSnapshot: inRangeSyncWithFees,
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [syncJob] });

  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: baseAuto,
        syncSnapshot: inRangeSyncWithFees,
      };
    }
  };

  try {
    await runWorkerTick(db, stubWorkerEnv, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const syncDone = db._state.jobs.find((j) => j.id === JOB_SYNC);
    assert.equal(syncDone?.status, "completed");
    const reinvestJob = db._state.jobs.find((j) => j.type === "reinvest");
    assert.ok(reinvestJob);
    assert.equal(reinvestJob!.status, "pending");
    assert.equal(reinvestJob!.positionId, PID1);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: sync does not enqueue reinvest when out of range (rebalance instead)", async () => {
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation: {
      autoRebalance: baseAuto,
      syncSnapshot: { ...inRangeSyncWithFees, poolTick: 220 },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [syncJob] });

  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: baseAuto,
        syncSnapshot: { ...inRangeSyncWithFees, poolTick: 220 },
      };
    }
  };

  try {
    await runWorkerTick(db, stubWorkerEnv, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const reinvestJob = db._state.jobs.find((j) => j.type === "reinvest");
    assert.equal(reinvestJob, undefined);
    const rebalanceJob = db._state.jobs.find((j) => j.type === "rebalance");
    assert.ok(rebalanceJob);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});
