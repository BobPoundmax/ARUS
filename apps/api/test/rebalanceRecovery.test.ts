import test from "node:test";
import assert from "node:assert/strict";
import {
  isRecoveryEligible,
  isPositionRecovering,
  needsRebalanceRecovery,
  assessRecoveryTailPreflight,
  RECOVERY_MAX_TAIL_ATTEMPTS,
  shouldCancelStaleAutoRebalanceJob,
  enqueueRebalanceRecoveryIfNeeded,
  shouldEnqueueClosedPositionForSync,
  stampRecoveryCloseSnapshotIfNeeded,
  stampRecoveryInterimMetricsIfNeeded,
  activeSegmentHasCloseSyncSnapshot,
  shouldIncludePositionInList,
  positionRowHasListableOnChainValue,
} from "../src/services/rebalance/rebalanceRecovery.ts";
import { isRebalanceInFlightAutomation } from "../src/services/rebalance/rebalanceInFlight.ts";
import { parseChain, serializeChain } from "../src/services/positionPerformanceService.ts";
import {
  buildBaselineFromSync,
  initialChain,
  serializeUsdRational,
  syncAmountsFromRecord,
} from "@arus/domain";
import type { AutoRebalanceSettings } from "../src/services/uniswap/autoRebalance.ts";

const validAuto: AutoRebalanceSettings = {
  enabled: true,
  bufferTicks: 10,
  bufferInsideEnabled: true,
  ticksBelowPrice: 60,
  ticksAbovePrice: 60,
  preMintSwapMode: "heuristic",
  reinvest: { enabled: false, bufferTicks: 0 },
};

const baseAutomation = {
  autoRebalance: {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: true,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic",
  },
  syncSnapshot: {
    liquidity: "0",
    amount0: "1000000",
    amount1: "2000000",
    tickLower: 100,
    tickUpper: 200,
    poolTick: 150,
    tickSpacing: 5,
    token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    token1: "0x4200000000000000000000000000000000000006",
    fee: 500,
    sqrtPriceX96:
      "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
  },
};

function automationWithMidRebalanceCloseSnapshot(): Record<string, unknown> {
  const sync = baseAutomation.syncSnapshot as Record<string, unknown>;
  return {
    ...baseAutomation,
    positionChain: {
      chainStartedAt: "2025-01-01T00:00:00.000Z",
      chainStartUsd: { num: "100", den: "1" },
      chainFeesCollectedUsd: { num: "0", den: "1" },
      segments: [
        {
          nftTokenId: "42",
          startedAt: "2025-01-01T00:00:00.000Z",
          endedAt: null,
          startUsd: { num: "100", den: "1" },
          endUsd: null,
          closeSyncSnapshot: sync,
        },
      ],
    },
  };
}

test("RECOVERY_MAX_TAIL_ATTEMPTS is 3", () => {
  assert.equal(RECOVERY_MAX_TAIL_ATTEMPTS, 3);
});

test("needsRebalanceRecovery false for closed position without recoveryPending", () => {
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation: baseAutomation as Record<string, unknown>,
      syncSnapshot: { liquidity: "0" },
      positionStatus: "closed",
      hasPendingRebalanceJob: false,
    }),
    false,
  );
});

test("needsRebalanceRecovery true for closed position with recoveryPending", () => {
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation: { ...baseAutomation, recoveryPending: true } as Record<string, unknown>,
      syncSnapshot: { liquidity: "0" },
      positionStatus: "closed",
      hasPendingRebalanceJob: false,
    }),
    true,
  );
});

test("needsRebalanceRecovery false for active zero liquidity without closeSyncSnapshot", () => {
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation: baseAutomation as Record<string, unknown>,
      syncSnapshot: { liquidity: "0" },
      positionStatus: "active",
      hasPendingRebalanceJob: false,
    }),
    false,
  );
  assert.equal(activeSegmentHasCloseSyncSnapshot(baseAutomation as Record<string, unknown>), false);
});

test("needsRebalanceRecovery true for active zero liquidity with closeSyncSnapshot", () => {
  const automation = automationWithMidRebalanceCloseSnapshot();
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation,
      syncSnapshot: { liquidity: "0" },
      positionStatus: "active",
      hasPendingRebalanceJob: false,
    }),
    true,
  );
});

test("isPositionRecovering only for recoveryPending or in-flight", () => {
  assert.equal(
    isPositionRecovering({
      automation: baseAutomation,
      status: "active",
      rebalanceInFlight: false,
      hasPendingRebalanceJob: false,
    }),
    false,
  );
  assert.equal(
    isPositionRecovering({
      automation: { ...baseAutomation, recoveryPending: true },
      status: "active",
      rebalanceInFlight: false,
      hasPendingRebalanceJob: false,
    }),
    true,
  );
});

test("assessRecoveryTailPreflight insufficient_wallet when proceeds empty", () => {
  const result = assessRecoveryTailPreflight({
    automation: { autoRebalance: baseAutomation.autoRebalance },
    syncSnapshot: { liquidity: "0", amount0: "0", amount1: "0" },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "insufficient_wallet");
});

test("needsRebalanceRecovery false when liquidity positive", () => {
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation: baseAutomation as Record<string, unknown>,
      syncSnapshot: { liquidity: "1000" },
      positionStatus: "active",
      hasPendingRebalanceJob: false,
    }),
    false,
  );
});

test("needsRebalanceRecovery false when rebalance job pending", () => {
  assert.equal(
    needsRebalanceRecovery({
      auto: validAuto,
      automation: { ...baseAutomation, recoveryPending: true } as Record<string, unknown>,
      syncSnapshot: { liquidity: "0" },
      positionStatus: "closed",
      hasPendingRebalanceJob: true,
    }),
    false,
  );
});

test("needsRebalanceRecovery false when recovery abandoned", () => {
  assert.equal(
    isRecoveryEligible(
      { ...baseAutomation, recoveryPending: true, recoveryAbandonedAt: "2025-01-01" } as Record<
        string,
        unknown
      >,
      "closed",
    ),
    false,
  );
});

test("shouldEnqueueClosedPositionForSync false without recoveryPending", () => {
  assert.equal(shouldEnqueueClosedPositionForSync(baseAutomation, "closed"), false);
});

test("shouldEnqueueClosedPositionForSync true when closed snapshot still shows liquidity", () => {
  assert.equal(
    shouldEnqueueClosedPositionForSync(
      { ...baseAutomation, syncSnapshot: { liquidity: "1000" } },
      "closed",
    ),
    true,
  );
});

test("shouldEnqueueClosedPositionForSync true with recoveryPending", () => {
  assert.equal(
    shouldEnqueueClosedPositionForSync({ ...baseAutomation, recoveryPending: true }, "closed"),
    true,
  );
});

test("shouldCancelStaleAutoRebalanceJob false for tail stage", () => {
  assert.equal(
    shouldCancelStaleAutoRebalanceJob({
      auto: validAuto,
      syncSnapshot: { liquidity: "1000", tickLower: 100, tickUpper: 200, poolTick: 150, tickSpacing: 5 },
      saga: {
        version: 1,
        stage: "tail",
        exitProceeds0: "1",
        exitProceeds1: "2",
      },
    }),
    false,
  );
});

test("shouldCancelStaleAutoRebalanceJob false when exit txs recorded", () => {
  assert.equal(
    shouldCancelStaleAutoRebalanceJob({
      auto: validAuto,
      syncSnapshot: { liquidity: "1000", tickLower: 100, tickUpper: 200, poolTick: 150, tickSpacing: 5 },
      saga: {
        version: 1,
        stage: "exit",
        txHashes: ["0xabc"],
      },
    }),
    false,
  );
});

test("shouldCancelStaleAutoRebalanceJob false when liquidity already zero", () => {
  assert.equal(
    shouldCancelStaleAutoRebalanceJob({
      auto: validAuto,
      syncSnapshot: { liquidity: "0", tickLower: 100, tickUpper: 200, poolTick: 150, tickSpacing: 5 },
      saga: null,
    }),
    false,
  );
});

test("shouldCancelStaleAutoRebalanceJob true for fresh exit when trigger gone", () => {
  assert.equal(
    shouldCancelStaleAutoRebalanceJob({
      auto: validAuto,
      syncSnapshot: { liquidity: "1000", tickLower: 100, tickUpper: 200, poolTick: 150, tickSpacing: 5 },
      saga: null,
    }),
    true,
  );
});

test("enqueueRebalanceRecoveryIfNeeded reactivates closed position with recoveryPending and enqueues tail job", async () => {
  const positionId = "11111111-1111-1111-1111-111111111111";
  const userId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const state = {
    positions: [
      {
        id: positionId,
        userId,
        status: "closed",
        automation: {
          ...baseAutomation,
          recoveryPending: true,
        },
      },
    ],
    jobs: [] as Array<Record<string, unknown>>,
  };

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
    update() {
      return {
        set(vals: Record<string, unknown>) {
          return {
            where() {
              const pos = state.positions[0]!;
              if (vals.status) pos.status = vals.status as string;
              if (vals.automation) pos.automation = vals.automation as Record<string, unknown>;
              return Promise.resolve();
            },
          };
        },
      };
    },
    insert() {
      return {
        values(job: Record<string, unknown>) {
          state.jobs.push(job);
          return Promise.resolve();
        },
      };
    },
  } as unknown as import("../src/db/client.js").Db;

  const ok = await enqueueRebalanceRecoveryIfNeeded(db, {
    positionId,
    userId,
    status: "closed",
    chainId: 8453,
    automation: state.positions[0]!.automation as Record<string, unknown>,
  });

  assert.equal(ok, true);
  assert.equal(state.positions[0]!.status, "active");
  assert.equal(isRebalanceInFlightAutomation(state.positions[0]!.automation), true);
  assert.equal(state.positions[0]!.automation.recoveryPending, true);
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0]!.type, "rebalance");
  const payload = state.jobs[0]!.payload as Record<string, unknown>;
  const saga = payload.rebalanceSaga as Record<string, unknown>;
  assert.equal(saga.stage, "tail");
  assert.equal(payload.source, "recovery");
});

test("enqueueRebalanceRecoveryIfNeeded with liquidity still on-chain enqueues an exit-first job (no dust tail)", async () => {
  const positionId = "11111111-1111-1111-1111-111111111111";
  const userId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  // recoveryPending makes it eligible even though liquidity is still positive.
  const automation = {
    ...baseAutomation,
    recoveryPending: true,
    syncSnapshot: { ...baseAutomation.syncSnapshot, liquidity: "123456" },
  };
  const state = {
    positions: [{ id: positionId, userId, status: "active", automation }],
    jobs: [] as Array<Record<string, unknown>>,
  };

  const db = {
    select() {
      return { from() { return { where() { return { limit: async () => [] }; } }; } };
    },
    update() {
      return {
        set(vals: Record<string, unknown>) {
          return {
            where() {
              const pos = state.positions[0]!;
              if (vals.status) pos.status = vals.status as string;
              if (vals.automation) pos.automation = vals.automation as typeof automation;
              return Promise.resolve();
            },
          };
        },
      };
    },
    insert() {
      return {
        values(job: Record<string, unknown>) {
          state.jobs.push(job);
          return Promise.resolve();
        },
      };
    },
  } as unknown as import("../src/db/client.js").Db;

  const ok = await enqueueRebalanceRecoveryIfNeeded(db, {
    positionId,
    userId,
    status: "active",
    chainId: 8453,
    automation: automation as Record<string, unknown>,
  });

  assert.equal(ok, true);
  assert.equal(state.jobs.length, 1);
  const payload = state.jobs[0]!.payload as Record<string, unknown>;
  const saga = payload.rebalanceSaga as Record<string, unknown>;
  // Full exit must run first — no forced tail and no precomputed exit proceeds.
  assert.equal(saga.stage, "exit");
  assert.equal(saga.exitProceeds0, undefined);
  assert.equal(saga.exitProceeds1, undefined);
  assert.equal(payload.source, "recovery");
});

test("enqueueRebalanceRecoveryIfNeeded skips closed row without recoveryPending", async () => {
  const positionId = "11111111-1111-1111-1111-111111111111";
  const userId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const state = {
    positions: [
      {
        id: positionId,
        userId,
        status: "closed",
        automation: baseAutomation,
      },
    ],
    jobs: [] as Array<Record<string, unknown>>,
  };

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
    update() {
      throw new Error("should not update");
    },
    insert() {
      throw new Error("should not insert");
    },
  } as unknown as import("../src/db/client.js").Db;

  const ok = await enqueueRebalanceRecoveryIfNeeded(db, {
    positionId,
    userId,
    status: "closed",
    chainId: 8453,
    automation: state.positions[0]!.automation as Record<string, unknown>,
  });

  assert.equal(ok, false);
});

test("stampRecoveryCloseSnapshotIfNeeded skips empty sync when liquidity is zero", () => {
  const meta = { symbol0: "USDC", symbol1: "WETH", dec0: 6, dec1: 18 };
  const syncSnapshot = {
    ...baseAutomation.syncSnapshot,
    liquidity: "0",
    amount0: "0",
    amount1: "0",
  };
  const baseline = buildBaselineFromSync(
    syncAmountsFromRecord(syncSnapshot as Record<string, unknown>),
    syncSnapshot as Record<string, unknown>,
    meta,
    "2025-01-01T00:00:00.000Z",
  );
  const chain = initialChain("5201053", baseline.usd, "2025-01-01T00:00:00.000Z");
  const automation = {
    ...baseAutomation,
    syncSnapshot,
    performanceBaseline: {
      capturedAt: baseline.capturedAt,
      usd: baseline.usd ? serializeUsdRational(baseline.usd) : null,
      amount0: baseline.amount0,
      amount1: baseline.amount1,
      sqrtPriceX96: baseline.sqrtPriceX96,
      token0: syncSnapshot.token0,
      token1: syncSnapshot.token1,
    },
    positionChain: serializeChain(chain),
  };

  const out = stampRecoveryCloseSnapshotIfNeeded(
    automation as Record<string, unknown>,
    8453,
    syncSnapshot as Record<string, unknown>,
  );
  const parsed = parseChain(out.positionChain);
  const active = parsed?.segments.find((s) => s.endedAt === null);
  assert.ok(active);
  assert.equal(active!.closeSyncSnapshot, null);
});

test("stampRecoveryInterimMetricsIfNeeded skips when close snapshot has no principal", () => {
  const emptyCloseSnapshot = {
    token0: baseAutomation.syncSnapshot.token0,
    token1: baseAutomation.syncSnapshot.token1,
    amount0: "0",
    amount1: "0",
    liquidity: "0",
    sqrtPriceX96: baseAutomation.syncSnapshot.sqrtPriceX96,
    uncollectedFees0: "0",
    uncollectedFees1: "0",
    tokensOwed0: "0",
    tokensOwed1: "0",
  };
  const chain = initialChain("5201053", null, "2025-01-01T00:00:00.000Z");
  const segments = [{ ...chain.segments[0]!, closeSyncSnapshot: emptyCloseSnapshot }];
  const automation = {
    ...baseAutomation,
    positionChain: serializeChain({ ...chain, segments }),
  };

  const out = stampRecoveryInterimMetricsIfNeeded(automation as Record<string, unknown>, 8453);
  const parsed = parseChain(out.positionChain);
  const active = parsed?.segments.find((s) => s.endedAt === null);
  assert.ok(active);
  assert.equal(active!.endUsd, null);
  assert.equal(active!.feesEarnedUsd, null);
});

test("positionRowHasListableOnChainValue counts uncollected fees without tokensOwed", () => {
  const automation = {
    syncSnapshot: {
      liquidity: "0",
      tokensOwed0: "0",
      tokensOwed1: "0",
      uncollectedFees0: "316000000000000",
      uncollectedFees1: "692208",
    },
  };
  assert.equal(positionRowHasListableOnChainValue(automation), true);
});

test("shouldIncludePositionInList keeps active rows with zero snapshot", () => {
  const automation = {
    autoRebalance: { enabled: false },
    syncSnapshot: {
      liquidity: "0",
      amount0: "0",
      amount1: "0",
      tokensOwed0: "0",
      tokensOwed1: "0",
      uncollectedFees0: "0",
      uncollectedFees1: "0",
    },
  };
  assert.equal(shouldIncludePositionInList(automation, "active"), true);
});
