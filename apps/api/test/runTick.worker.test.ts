import test from "node:test";
import assert from "node:assert/strict";
import type { Env } from "../src/lib/env.js";
import {
  enqueueAutoRebalanceSyncJobs,
  hasPendingSyncForPosition,
  runWorkerTick,
  workerTickDeps,
} from "../src/worker/runTick.ts";
import { createTickMemoryDb, type MemJob, type MemPos, type MemWallet } from "./tickMemoryDb.ts";
import { seedRegistryCacheForTests } from "../src/services/registry.ts";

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

/** Worker tests bypass `loadEnv()`; rebalance retry/backoff requires these fields. */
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
};

const PID1 = "11111111-1111-1111-1111-111111111111";
const PID2 = "22222222-2222-2222-2222-222222222222";
const PID3 = "33333333-3333-3333-3333-333333333333";
const UID1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const JOB_UNSUPPORTED = "44444444-4444-4444-4444-444444444444";
const JOB_REBAL = "55555555-5555-5555-5555-555555555555";
const JOB_SYNC = "66666666-6666-6666-6666-666666666666";
const WID1 = "77777777-7777-7777-7777-777777777777";

/** Post-mint sync must report non-zero liquidity for worker mint verification. */
function syncMockWithMintedLiquidity(db: ReturnType<typeof createTickMemoryDb>) {
  return async (_db: unknown, _env: unknown, p: MemPos) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (!row) return;
    const auto = (row.automation ?? {}) as Record<string, unknown>;
    const sync = (auto.syncSnapshot ?? {}) as Record<string, unknown>;
    row.automation = {
      ...auto,
      syncSnapshot: {
        ...sync,
        liquidity: "1000",
        amount0: sync.amount0 ?? "100",
        amount1: sync.amount1 ?? "200",
      },
    };
  };
}

function mockFundedMintPositionSnapshot() {
  return async (_client: unknown, _chainId: number, _tokenId: bigint) => ({
    token0: "0x4200000000000000000000000000000000000006",
    token1: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    fee: 3000,
    tickLower: -887220,
    tickUpper: 887220,
    liquidity: "1000",
    tokensOwed0: "0",
    tokensOwed1: "0",
    uncollectedFees0: "0",
    uncollectedFees1: "0",
    sqrtPriceX96: "79228162514264337593543950336",
    poolTick: 0,
    tickSpacing: 60,
    poolLiquidity: "1000000",
    amount0: "100",
    amount1: "200",
    poolAddress: "0x0000000000000000000000000000000000000003",
  });
}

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

test("enqueueAutoRebalanceSyncJobs inserts enabled active and closed positions and dedupes", async () => {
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
      automation: { autoRebalance: baseAuto, recoveryPending: true },
    },
  ];
  const db = createTickMemoryDb({ positions, jobs: [] });
  const n = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n, 2);
  assert.equal(db._state.jobs.length, 2);
  const syncPids = db._state.jobs.map((j) => j.positionId).sort();
  assert.deepEqual(syncPids, [PID1, PID3].sort());

  const n2 = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n2, 0);
  assert.equal(db._state.jobs.length, 2);
});

test("enqueueAutoRebalanceSyncJobs skips closed without recoveryPending", async () => {
  const positions: MemPos[] = [
    {
      id: PID1,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "1",
      status: "closed",
      automation: { autoRebalance: baseAuto },
    },
  ];
  const db = createTickMemoryDb({ positions, jobs: [] });
  const n = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n, 0);
  assert.equal(db._state.jobs.length, 0);
});

test("enqueueAutoRebalanceSyncJobs skips archived and abandoned rows", async () => {
  const positions: MemPos[] = [
    {
      id: PID1,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "1",
      status: "archived",
      automation: { autoRebalance: baseAuto, recoveryPending: true },
    },
    {
      id: PID2,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "2",
      status: "closed",
      automation: {
        autoRebalance: baseAuto,
        recoveryPending: true,
        recoveryAbandonedAt: "2025-01-01",
      },
    },
  ];
  const db = createTickMemoryDb({ positions, jobs: [] });
  const n = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n, 0);
});

test("enqueueAutoRebalanceSyncJobs skips billing_credit_paused users", async () => {
  const positions: MemPos[] = [
    {
      id: PID1,
      userId: UID1,
      chainId: 8453,
      nftTokenId: "1",
      status: "active",
      automation: { autoRebalance: baseAuto },
    },
  ];
  const db = createTickMemoryDb({
    positions,
    jobs: [],
    profiles: [{ userId: UID1, billingCreditPaused: true }],
  });
  const n = await enqueueAutoRebalanceSyncJobs(db);
  assert.equal(n, 0);
  assert.equal(db._state.jobs.length, 0);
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
  const out = await runWorkerTick(db, stubWorkerEnv, { skipEnqueueAutoRebalanceSyncJobs: true });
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
  const pkWalletWithoutKey: MemWallet = {
    id: WID1,
    userId: UID1,
    mode: "pk",
    executorAddress: "0x0000000000000000000000000000000000000001",
    encPayload: null,
    revokedAt: null,
    createdAt: new Date(),
  };
  const db = createTickMemoryDb({
    positions: [position],
    jobs: [rebalanceJob],
    wallets: [pkWalletWithoutKey],
  });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async () => {};
  try {
    const out = await runWorkerTick(db, stubWorkerEnv, { skipEnqueueAutoRebalanceSyncJobs: true });
    assert.equal(out.processed, 1);
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "failed");
    assert.equal(j!.attempts, 5);
    assert.equal(j!.lastError, "pk_wallet_required");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: fatal wallet_mismatch fails job immediately", async () => {
  const automation = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 220,
      tickSpacing: 5,
      liquidity: "0",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
  const wallet: MemWallet = {
    id: WID1,
    userId: UID1,
    mode: "pk",
    executorAddress: "0x0000000000000000000000000000000000000999",
    encPayload: "enc",
    revokedAt: null,
    createdAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async () => {};
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
    });
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "failed");
    assert.ok(String(j!.lastError).includes("wallet_mismatch"));
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: exit stage completes leaves pending with saga tail", async () => {
  const automation = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 220,
      tickSpacing: 5,
      liquidity: "1000000000000000000",
      amount0: "1000",
      amount1: "2000",
      uncollectedFees0: "100",
      uncollectedFees1: "50",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
  const wallet: MemWallet = {
    id: WID1,
    userId: UID1,
    mode: "pk",
    executorAddress: "0x0000000000000000000000000000000000000001",
    encPayload: "enc",
    revokedAt: null,
    createdAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async () => {};
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async () => ({
    calls: [
      {
        chainId: 8453,
        to: "0x0000000000000000000000000000000000000002",
        data: "0x",
        value: 0n,
      },
    ],
    endsWithMint: false,
  });
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 1100n, balance1: 2050n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => null;
  workerTickDeps.resolveTxFees = async () => ({});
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
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "pending");
    const saga = (j!.payload as Record<string, unknown>)?.rebalanceSaga as Record<string, unknown>;
    assert.equal(saga?.stage, "tail");
    assert.ok(Array.isArray(saga?.txHashes) && (saga?.txHashes as string[]).length >= 1);
    assert.equal(saga?.exitProceeds0, "1100");
    assert.equal(saga?.exitProceeds1, "2050");
    const posAfter = db._state.positions.find((p) => p.id === PID1);
    assert.equal((posAfter!.automation as Record<string, unknown>).recoveryPending, true);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: tail stage passes exit proceeds capped by wallet to pipeline", async () => {
  const automation = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 220,
      tickSpacing: 5,
      liquidity: "0",
      amount0: "25",
      amount1: "75",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
    payload: {
      rebalanceSaga: {
        version: 1,
        stage: "tail",
        exitProceeds0: "25",
        exitProceeds1: "75",
      },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  let pipelineArgs: Parameters<(typeof workerTickDeps)["buildRebalancePipelineCalls"]>[1] | null =
    null;
  workerTickDeps.syncPositionFromChain = async () => {};
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async (_client, args) => {
    pipelineArgs = args;
    return {
      calls: [
        {
          chainId: 8453,
          to: "0x0000000000000000000000000000000000000002",
          data: "0x",
          value: 0n,
        },
      ],
      endsWithMint: true,
    };
  };
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 115n, balance1: 200n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => null;
  workerTickDeps.resolveTxFees = async () => ({});
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  workerTickDeps.getWalletClient = () =>
    ({
      sendTransaction: async () => "0x" + "bb".repeat(32),
    }) as ReturnType<(typeof workerTickDeps)["getWalletClient"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    assert.equal(pipelineArgs?.stage, "tail");
    assert.equal(pipelineArgs?.exitProceeds0, 25n);
    assert.equal(pipelineArgs?.exitProceeds1, 75n);
    assert.equal(pipelineArgs?.walletBalance0, 115n);
    assert.equal(pipelineArgs?.walletBalance1, 200n);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: recovery tail uses wallet budget capped to close proceeds", async () => {
  const automation = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 220,
      tickSpacing: 5,
      liquidity: "0",
      amount0: "100",
      amount1: "10",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
    attempts: 1,
    maxAttempts: 5,
    lastError: "rebalance_mint_unavailable_after_swap",
    payload: {
      source: "recovery",
      rebalanceSaga: {
        version: 1,
        stage: "tail",
        exitProceeds0: "100",
        exitProceeds1: "10",
      },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  let pipelineArgs: Parameters<(typeof workerTickDeps)["buildRebalancePipelineCalls"]>[1] | null =
    null;
  workerTickDeps.syncPositionFromChain = async () => {};
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async (_client, args) => {
    pipelineArgs = args;
    return {
      calls: [
        {
          chainId: 8453,
          to: "0x0000000000000000000000000000000000000002",
          data: "0x",
          value: 0n,
        },
      ],
      endsWithMint: true,
    };
  };
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 50n, balance1: 60n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => null;
  workerTickDeps.resolveTxFees = async () => ({});
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  workerTickDeps.getWalletClient = () =>
    ({
      sendTransaction: async () => "0x" + "bb".repeat(32),
    }) as ReturnType<(typeof workerTickDeps)["getWalletClient"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    assert.equal(pipelineArgs?.tailTotalsSource, "wallet");
    assert.equal(pipelineArgs?.skipPreMintSwap, undefined);
    assert.equal(pipelineArgs?.walletBalance0, 50n);
    assert.equal(pipelineArgs?.walletBalance1, 60n);
    assert.equal(pipelineArgs?.exitProceeds0, 100n);
    assert.equal(pipelineArgs?.exitProceeds1, 10n);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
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
          liquidity: "1000",
          amount0: "1000000",
          amount1: "2000000",
          token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          token1: "0x4200000000000000000000000000000000000006",
          fee: 500,
          sqrtPriceX96:
            "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
        },
      };
    }
  };
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async (_client, args) => {
    if (args.stage === "exit") {
      return { error: "exit_stage_nothing_pending" };
    }
    return { calls: [], endsWithMint: false };
  };
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 1n, balance1: 1n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => null;
  workerTickDeps.resolveTxFees = async () => ({});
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
    const out = await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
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

test("runWorkerTick: tail-stage rebalance not cancelled when trigger zone cleared", async () => {
  const automation = {
    autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      tickSpacing: 5,
      liquidity: "0",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
    payload: {
      rebalanceSaga: {
        version: 1,
        stage: "tail",
        txHashes: ["0x" + "aa".repeat(32)],
        exitProceeds0: "100",
        exitProceeds1: "200",
      },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  let pipelineCalled = false;
  workerTickDeps.syncPositionFromChain = syncMockWithMintedLiquidity(db);
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async () => {
    pipelineCalled = true;
    return {
      calls: [
        {
          chainId: 8453,
          to: "0x0000000000000000000000000000000000000002",
          data: "0x",
          value: 0n,
        },
      ],
      endsWithMint: true,
    };
  };
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 100n, balance1: 200n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => 42n;
  workerTickDeps.readPositionSnapshot = mockFundedMintPositionSnapshot();
  workerTickDeps.resolveTxFees = async () => ({});
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  workerTickDeps.getWalletClient = () =>
    ({
      sendTransaction: async () => "0x" + "bb".repeat(32),
    }) as ReturnType<(typeof workerTickDeps)["getWalletClient"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    assert.equal(pipelineCalled, true);
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "completed");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: sync auto-rebalance enqueue marks rebalanceInFlight", async () => {
  const automationBefore = {
    autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      tickSpacing: 5,
      liquidity: "1000",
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
  const db = createTickMemoryDb({ positions: [position], jobs: [syncJob], wallets: [] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
        syncSnapshot: {
          tickLower: 100,
          tickUpper: 200,
          poolTick: 105,
          tickSpacing: 5,
          liquidity: "1000",
        },
      };
    }
  };
  try {
    await runWorkerTick(db, stubWorkerEnv, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const row = db._state.positions.find((p) => p.id === PID1);
    assert.ok(row?.automation);
    const auto = row!.automation as Record<string, unknown>;
    assert.equal(auto.rebalanceInFlight, true);
    assert.equal(auto.pendingRebalanceCloseReason, "rebalance");
    const reb = db._state.jobs.find((j) => j.type === "rebalance");
    assert.ok(reb);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: tail mint verifies on-chain liquidity before linking nftTokenId", async () => {
  const automation = {
    autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      tickSpacing: 5,
      liquidity: "0",
      sqrtPriceX96:
        "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
      token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      token1: "0x4200000000000000000000000000000000000006",
      fee: 500,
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
    payload: {
      rebalanceSaga: {
        version: 1,
        stage: "tail",
        exitProceeds0: "100",
        exitProceeds1: "200",
      },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = syncMockWithMintedLiquidity(db);
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async () => ({
    calls: [
      {
        chainId: 8453,
        to: "0x0000000000000000000000000000000000000002",
        data: "0x",
        value: 0n,
      },
    ],
    endsWithMint: true,
  });
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 100n, balance1: 200n });
  workerTickDeps.parseMintedNpmTokenIdFromReceipt = () => 42n;
  workerTickDeps.readPositionSnapshot = mockFundedMintPositionSnapshot();
  workerTickDeps.resolveTxFees = async () => ({});
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  workerTickDeps.getWalletClient = () =>
    ({
      sendTransaction: async () => "0x" + "bb".repeat(32),
    }) as ReturnType<(typeof workerTickDeps)["getWalletClient"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "completed");
    const pos = db._state.positions.find((x) => x.id === PID1);
    assert.equal(pos!.nftTokenId, "42");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: sync does not enqueue second rebalance when one is running", async () => {
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation: {
      autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
      syncSnapshot: {
        tickLower: 100,
        tickUpper: 200,
        poolTick: 150,
        tickSpacing: 5,
        liquidity: "1000",
      },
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
  const runningRebalance: MemJob = {
    id: JOB_REBAL,
    type: "rebalance",
    positionId: PID1,
    userId: UID1,
    status: "running",
    runAfter: new Date(0),
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    payload: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [position], jobs: [syncJob, runningRebalance], wallets: [] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
        syncSnapshot: {
          tickLower: 100,
          tickUpper: 200,
          poolTick: 105,
          tickSpacing: 5,
          liquidity: "1000",
        },
      };
    }
  };
  try {
    await runWorkerTick(db, stubWorkerEnv, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const pendingRebalances = db._state.jobs.filter(
      (j) => j.type === "rebalance" && j.status === "pending" && j.positionId === PID1,
    );
    assert.equal(pendingRebalances.length, 0);
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: sync skips auto-rebalance enqueue when USD credit is zero", async () => {
  const position: MemPos = {
    id: PID1,
    userId: UID1,
    chainId: 8453,
    nftTokenId: "1",
    status: "active",
    automation: {
      autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
      syncSnapshot: {
        tickLower: 100,
        tickUpper: 200,
        poolTick: 150,
        tickSpacing: 5,
        liquidity: "1000",
      },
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
  const db = createTickMemoryDb({
    positions: [position],
    jobs: [syncJob],
    wallets: [],
    usdCreditBalance: "0",
  });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
        syncSnapshot: {
          tickLower: 100,
          tickUpper: 200,
          poolTick: 105,
          tickSpacing: 5,
          liquidity: "1000",
        },
      };
    }
  };
  try {
    await runWorkerTick(db, stubWorkerEnv, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const row = db._state.positions.find((p) => p.id === PID1);
    assert.equal((row?.automation as Record<string, unknown> | undefined)?.rebalanceInFlight, undefined);
    assert.equal(
      db._state.jobs.filter((j) => j.type === "rebalance" && j.positionId === PID1).length,
      0,
    );
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: stale auto-rebalance cancel clears rebalanceInFlight", async () => {
  const automation = {
    autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
    rebalanceInFlight: true,
    pendingRebalanceCloseReason: "rebalance",
    syncSnapshot: {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      tickSpacing: 5,
      liquidity: "1000",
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
  const wallet: MemWallet = {
    id: WID1,
    userId: UID1,
    mode: "pk",
    executorAddress: "0x0000000000000000000000000000000000000001",
    encPayload: "enc",
    revokedAt: null,
    createdAt: new Date(),
  };
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async (_db, _env, p) => {
    const row = db._state.positions.find((x) => x.id === p.id);
    if (row) {
      row.automation = {
        ...((row.automation ?? {}) as object),
        syncSnapshot: {
          tickLower: 100,
          tickUpper: 200,
          poolTick: 150,
          tickSpacing: 5,
          liquidity: "1000",
        },
      };
    }
  };
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const row = db._state.positions.find((p) => p.id === PID1);
    assert.equal((row?.automation as Record<string, unknown>).rebalanceInFlight, undefined);
    const j = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(j!.status, "completed");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});

test("runWorkerTick: dead tail rebalance re-enqueues recovery job when recoveryPending", async () => {
  const syncSnapshot = {
    tickLower: 100,
    tickUpper: 200,
    poolTick: 150,
    tickSpacing: 5,
    liquidity: "0",
    sqrtPriceX96:
      "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
    token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    token1: "0x4200000000000000000000000000000000000006",
    fee: 500,
    amount0: "0",
    amount1: "0",
  };
  const automation = {
    autoRebalance: { ...baseAuto, bufferInsideEnabled: true },
    recoveryPending: true,
    syncSnapshot,
    positionChain: {
      chainStartedAt: "2025-01-01T00:00:00.000Z",
      chainStartUsd: { num: "100", den: "1" },
      chainFeesCollectedUsd: { num: "0", den: "1" },
      segments: [
        {
          nftTokenId: "1",
          startedAt: "2025-01-01T00:00:00.000Z",
          endedAt: null,
          startUsd: { num: "100", den: "1" },
          endUsd: null,
          closeSyncSnapshot: {
            ...syncSnapshot,
            amount0: "1000",
            amount1: "2000",
          },
        },
      ],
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
    attempts: 4,
    maxAttempts: 5,
    lastError: "recovery_wallet_balance_lagging:wait_for_exit_settlement",
    payload: {
      rebalanceSaga: {
        version: 1,
        stage: "tail",
        txHashes: ["0x" + "aa".repeat(32)],
        exitProceeds0: "1000",
        exitProceeds1: "2000",
      },
    },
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
  const db = createTickMemoryDb({ positions: [position], jobs: [rebalanceJob], wallets: [wallet] });
  const prev = { ...workerTickDeps };
  workerTickDeps.syncPositionFromChain = async () => {};
  workerTickDeps.decryptPrivateKey = () => "0x" + "11".repeat(32) as `0x${string}`;
  workerTickDeps.privateKeyToAccount = () =>
    ({
      address: "0x0000000000000000000000000000000000000001",
    }) as ReturnType<(typeof workerTickDeps)["privateKeyToAccount"]>;
  workerTickDeps.buildRebalancePipelineCalls = async () => ({
    error: "recovery_wallet_balance_lagging",
    detail: "wait_for_exit_settlement",
  });
  workerTickDeps.readWalletTokenBalances = async () => ({ balance0: 100n, balance1: 200n });
  workerTickDeps.getPublicClient = () =>
    ({
      getTransactionCount: async () => 0n,
    }) as ReturnType<(typeof workerTickDeps)["getPublicClient"]>;
  try {
    await runWorkerTick(db, { ...stubWorkerEnv, PK_ENCRYPTION_KEY: "x".repeat(32) } as Env, {
      skipEnqueueAutoRebalanceSyncJobs: true,
      skipRebalanceSecondBatch: true,
    });
    const deadJob = db._state.jobs.find((x) => x.id === JOB_REBAL);
    assert.equal(deadJob!.status, "dead");
    const recoveryJob = db._state.jobs.find(
      (j) =>
        j.type === "rebalance" &&
        j.id !== JOB_REBAL &&
        j.positionId === PID1 &&
        j.status === "pending",
    );
    assert.ok(recoveryJob);
    const payload = recoveryJob!.payload as Record<string, unknown>;
    assert.equal(payload.source, "recovery");
  } finally {
    Object.assign(workerTickDeps, prev);
  }
});
