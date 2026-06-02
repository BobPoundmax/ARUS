import test from "node:test";
import assert from "node:assert/strict";
import {
  computeExitProceedsFromAutomation,
  exitProceedsFromSaga,
  exitProceedsToSagaStrings,
  mergeRebalanceSagaPayload,
  parseRebalanceSaga,
} from "../src/worker/rebalanceSaga.ts";

test("computeExitProceedsFromAutomation sums principal and uncollected fees", () => {
  const proceeds = computeExitProceedsFromAutomation({
    syncSnapshot: {
      amount0: "1000",
      amount1: "2000",
      uncollectedFees0: "100",
      uncollectedFees1: "50",
    },
  });
  assert.deepEqual(proceeds, { amount0: 1100n, amount1: 2050n });
});

test("computeExitProceedsFromAutomation falls back to closeSyncSnapshot when sync is empty", () => {
  const proceeds = computeExitProceedsFromAutomation({
    syncSnapshot: {
      amount0: "0",
      amount1: "0",
      uncollectedFees0: "0",
      uncollectedFees1: "0",
    },
    positionChain: {
      chainFeesCollectedUsd: { num: "0", den: "1" },
      segments: [
        {
          nftTokenId: "5201053",
          startedAt: "2026-05-27T00:00:00.000Z",
          endedAt: null,
          startUsd: { num: "1", den: "1" },
          endUsd: null,
          feesEarnedUsd: null,
          ilPctAtClose: null,
          valueChangePctAtClose: null,
          closeSyncSnapshot: {
            amount0: "1000",
            amount1: "2000",
            uncollectedFees0: "100",
            uncollectedFees1: "50",
          },
          feeReturnPct: null,
          feeApr: null,
          closeReason: null,
        },
      ],
    },
  });
  assert.deepEqual(proceeds, { amount0: 1100n, amount1: 2050n });
});

test("parseRebalanceSaga reads exitProceeds fields", () => {
  const saga = parseRebalanceSaga({
    rebalanceSaga: {
      version: 1,
      stage: "tail",
      exitProceeds0: "1100",
      exitProceeds1: "2050",
    },
  });
  assert.equal(saga?.exitProceeds0, "1100");
  assert.equal(saga?.exitProceeds1, "2050");
  assert.deepEqual(exitProceedsFromSaga(saga), { amount0: 1100n, amount1: 2050n });
});

test("mergeRebalanceSagaPayload preserves exitProceeds on patch", () => {
  const merged = mergeRebalanceSagaPayload(null, {
    stage: "tail",
    ...exitProceedsToSagaStrings({ amount0: 25n, amount1: 75n }),
  });
  const saga = parseRebalanceSaga(merged);
  assert.equal(saga?.stage, "tail");
  assert.deepEqual(exitProceedsFromSaga(saga), { amount0: 25n, amount1: 75n });
});
