import test from "node:test";
import assert from "node:assert/strict";
import type { PerformanceBaseline } from "@arus/domain";
import {
  buildBaselineFromSync,
  initialChain,
  initialLedger,
  principalUsdFromSync,
  serializeUsdRational,
  syncAmountsFromRecord,
  type UsdRational,
} from "@arus/domain";
import {
  applyPerformanceAfterSync,
  closeAndOpenSegment,
  mergeAutomationOnPatch,
  parseChain,
  pruneFailedRebalanceZeroSegments,
  recomputeCorruptedSegmentFees,
  serializeChain,
  stampActiveSegmentExitInterimMetrics,
  stampSegmentCloseSnapshot,
} from "../src/services/positionPerformanceService.js";

const CHAIN_ID = 8453;
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const Q96 = (1n << 96n).toString();

const meta = { symbol0: "WETH", symbol1: "USDC", dec0: 18, dec1: 6 };

function assertUsdRationalEqual(
  actual: UsdRational | null | undefined,
  expected: UsdRational | null,
) {
  assert.ok(actual && expected);
  assert.equal(actual.num * expected.den, expected.num * actual.den);
}

function serializeBaseline(b: PerformanceBaseline): Record<string, unknown> {
  return {
    capturedAt: b.capturedAt,
    usd: b.usd ? serializeUsdRational(b.usd) : null,
    amount0: b.amount0,
    amount1: b.amount1,
    sqrtPriceX96: b.sqrtPriceX96,
    token0: b.token0,
    token1: b.token1,
  };
}

function makeCloseOpenSnapshots() {
  const previousSyncSnapshot = {
    token0: WETH,
    token1: USDC,
    amount0: "2000000000000000000",
    amount1: "4000000",
    sqrtPriceX96: Q96,
    uncollectedFees0: "0",
    uncollectedFees1: "0",
    tokensOwed0: "0",
    tokensOwed1: "0",
  };
  const newSyncSnapshot = {
    ...previousSyncSnapshot,
    amount0: "1000000000000000000",
    amount1: "2000000",
  };
  const closePrincipal = principalUsdFromSync(
    syncAmountsFromRecord(previousSyncSnapshot),
    meta,
  );
  const openPrincipal = principalUsdFromSync(syncAmountsFromRecord(newSyncSnapshot), meta);
  return { previousSyncSnapshot, newSyncSnapshot, closePrincipal, openPrincipal };
}

function baseAutomation(previousSyncSnapshot: Record<string, unknown>) {
  const baseline = buildBaselineFromSync(
    syncAmountsFromRecord(previousSyncSnapshot),
    previousSyncSnapshot,
    meta,
    "2025-01-01T00:00:00.000Z",
  );
  const chain = initialChain("100", baseline.usd, "2025-01-01T00:00:00.000Z");
  const ledger = initialLedger();
  return {
    autoRebalance: { enabled: true },
    syncSnapshot: previousSyncSnapshot,
    performanceBaseline: serializeBaseline(baseline),
    performanceLedger: {
      feesCollectedUsd: serializeUsdRational(ledger.feesCollectedUsd),
      lastUncollectedUsd: null,
      lastSyncedAt: null,
    },
    positionChain: serializeChain(chain),
  };
}

test("closeAndOpenSegment: endUsd from close sync, startUsd from open sync", () => {
  const { previousSyncSnapshot, newSyncSnapshot, closePrincipal, openPrincipal } =
    makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
  };

  const out = closeAndOpenSegment({
    automation,
    chainId: CHAIN_ID,
    oldNftTokenId: "100",
    newNftTokenId: "200",
    closeReason: "rebalance",
    closeSyncRecord: previousSyncSnapshot,
    tokenMeta: meta,
    nowIso: "2025-01-02T00:00:00.000Z",
  });

  const chain = parseChain(out.positionChain);
  assert.ok(chain);
  const closed = chain.segments.find((s) => s.nftTokenId === "100");
  const opened = chain.segments.find((s) => s.nftTokenId === "200");
  assert.ok(closed?.endedAt);
  assertUsdRationalEqual(closed.endUsd, closePrincipal);
  assertUsdRationalEqual(opened?.startUsd, openPrincipal);
  assert.notEqual(closed.endUsd!.num * openPrincipal!.den, openPrincipal!.num * closed.endUsd!.den);
});

test("applyPerformanceAfterSync: uses previousSyncSnapshot for segment endUsd", () => {
  const { previousSyncSnapshot, newSyncSnapshot, closePrincipal, openPrincipal } =
    makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
  };

  const out = applyPerformanceAfterSync({
    automation,
    chainId: CHAIN_ID,
    nftTokenId: "200",
    syncedAt: "2025-01-02T00:00:00.000Z",
    previousSyncSnapshot,
    tokenMeta: meta,
  });

  const chain = parseChain(out.positionChain);
  assert.ok(chain);
  const closed = chain.segments.find((s) => s.nftTokenId === "100");
  const opened = chain.segments.find((s) => s.nftTokenId === "200");
  assertUsdRationalEqual(closed?.endUsd, closePrincipal);
  assertUsdRationalEqual(opened?.startUsd, openPrincipal);
});

test("closeAndOpenSegment: prefers frozen closeSyncSnapshot over empty previousSyncSnapshot", () => {
  const { previousSyncSnapshot, newSyncSnapshot, closePrincipal } = makeCloseOpenSnapshots();
  const emptyPreviousSyncSnapshot = {
    ...previousSyncSnapshot,
    amount0: "0",
    amount1: "0",
    liquidity: "0",
  };
  let automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
  };
  automation = stampSegmentCloseSnapshot({
    automation,
    closeSyncSnapshot: previousSyncSnapshot,
  });

  const out = closeAndOpenSegment({
    automation,
    chainId: CHAIN_ID,
    oldNftTokenId: "100",
    newNftTokenId: "200",
    closeReason: "rebalance",
    closeSyncRecord: emptyPreviousSyncSnapshot,
    tokenMeta: meta,
    nowIso: "2025-01-02T00:00:00.000Z",
  });

  const chain = parseChain(out.positionChain);
  assert.ok(chain);
  const closed = chain.segments.find((s) => s.nftTokenId === "100");
  assertUsdRationalEqual(closed?.endUsd, closePrincipal);
});

test("closeAndOpenSegment: valueChangePctAtClose from start/end principal", () => {
  const { previousSyncSnapshot, newSyncSnapshot, closePrincipal, openPrincipal } =
    makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
  };

  const out = closeAndOpenSegment({
    automation,
    chainId: CHAIN_ID,
    oldNftTokenId: "100",
    newNftTokenId: "200",
    closeReason: "rebalance",
    closeSyncRecord: previousSyncSnapshot,
    tokenMeta: meta,
    nowIso: "2025-01-02T00:00:00.000Z",
  });

  const chain = parseChain(out.positionChain);
  assert.ok(chain);
  const closed = chain.segments.find((s) => s.nftTokenId === "100");
  assert.ok(closed?.valueChangePctAtClose !== null);
  assert.ok(Math.abs(closed!.valueChangePctAtClose!) < 0.01);
  assert.equal(closed?.ilPctAtClose, null);
  assert.ok(openPrincipal);
});

test("stampSegmentCloseSnapshot: first-write-wins", () => {
  const { previousSyncSnapshot, newSyncSnapshot } = makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
  };

  const first = stampSegmentCloseSnapshot({
    automation,
    closeSyncSnapshot: previousSyncSnapshot,
  });
  const second = stampSegmentCloseSnapshot({
    automation: first,
    closeSyncSnapshot: { ...previousSyncSnapshot, amount0: "0", amount1: "0" },
  });

  assert.equal(first, second);
  const chain = parseChain(second.positionChain);
  assert.ok(chain?.segments[0]?.closeSyncSnapshot);
  assert.equal(chain.segments[0]!.closeSyncSnapshot!.amount0, previousSyncSnapshot.amount0);
});

test("applyPerformanceAfterSync uses pendingRebalanceCloseReason manual_rebalance", () => {
  const { previousSyncSnapshot, newSyncSnapshot } = makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: newSyncSnapshot,
    pendingRebalanceCloseReason: "manual_rebalance",
    rebalanceInFlight: true,
  };

  const out = applyPerformanceAfterSync({
    automation,
    chainId: CHAIN_ID,
    nftTokenId: "200",
    syncedAt: "2025-01-02T00:00:00.000Z",
    previousSyncSnapshot,
    tokenMeta: meta,
  });

  const chain = parseChain(out.positionChain);
  const closed = chain?.segments.find((s) => s.nftTokenId === "100");
  assert.equal(closed?.closeReason, "manual_rebalance");
  assert.equal(out.rebalanceInFlight, undefined);
  assert.equal(out.pendingRebalanceCloseReason, undefined);
});

test("stampActiveSegmentExitInterimMetrics records exit value on active segment during recovery", () => {
  const { previousSyncSnapshot, newSyncSnapshot, closePrincipal } = makeCloseOpenSnapshots();
  const emptySyncSnapshot = {
    ...newSyncSnapshot,
    amount0: "0",
    amount1: "0",
    liquidity: "0",
  };
  let automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: emptySyncSnapshot,
  };
  automation = stampSegmentCloseSnapshot({
    automation,
    closeSyncSnapshot: previousSyncSnapshot,
  });

  const out = stampActiveSegmentExitInterimMetrics(automation, {
    chainId: CHAIN_ID,
    nowIso: "2025-01-02T00:00:00.000Z",
    tokenMeta: meta,
  });

  const chain = parseChain(out.positionChain);
  const active = chain?.segments.find((s) => s.endedAt === null);
  assert.ok(active);
  assert.equal(active!.endedAt, null);
  assertUsdRationalEqual(active!.endUsd, closePrincipal);
  assert.ok(active!.valueChangePctAtClose !== null);
  assert.ok(Math.abs(active!.valueChangePctAtClose!) < 0.01);
});

test("applyPerformanceAfterSync: skips fee ledger updates while rebalance in flight", () => {
  const { previousSyncSnapshot } = makeCloseOpenSnapshots();
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    rebalanceInFlight: true,
    performanceLedger: {
      feesCollectedUsd: serializeUsdRational({ num: 5n, den: 1n }),
      lastUncollectedUsd: serializeUsdRational({ num: 10n, den: 1n }),
      lastSyncedAt: "2025-01-01T00:00:00.000Z",
    },
  };
  const inflatedSync = {
    ...previousSyncSnapshot,
    uncollectedFees1: "999999999999",
  };

  const out = applyPerformanceAfterSync({
    automation: { ...automation, syncSnapshot: inflatedSync },
    chainId: CHAIN_ID,
    nftTokenId: "100",
    syncedAt: "2025-01-02T00:00:00.000Z",
    tokenMeta: meta,
  });

  const ledger = out.performanceLedger as {
    feesCollectedUsd: { num: string; den: string };
    lastUncollectedUsd: { num: string; den: string } | null;
    lastSyncedAt: string | null;
  };
  assert.equal(ledger.feesCollectedUsd.num, "5");
  assert.equal(ledger.lastUncollectedUsd?.num, "10");
  assert.equal(ledger.lastSyncedAt, "2025-01-02T00:00:00.000Z");
});

test("recomputeCorruptedSegmentFees repairs principal-scale inflated segment fees", () => {
  const { previousSyncSnapshot } = makeCloseOpenSnapshots();
  const automation = baseAutomation(previousSyncSnapshot);
  const chain = parseChain(automation.positionChain);
  assert.ok(chain);
  const startUsd = chain.segments[0]!.startUsd!;
  const inflatedFees = {
    num: (startUsd.num * 101n) / 100n,
    den: startUsd.den,
  };
  const segments = [
    {
      ...chain.segments[0]!,
      endedAt: "2025-01-02T00:00:00.000Z",
      endUsd: startUsd,
      feesEarnedUsd: inflatedFees,
      feeReturnPct: 101,
      feeApr: 36865,
      closeReason: "rebalance" as const,
    },
  ];
  const poisoned = {
    ...automation,
    positionChain: serializeChain({ ...chain, segments }),
  };

  const { automation: fixed, fixedCount } = recomputeCorruptedSegmentFees(
    poisoned,
    CHAIN_ID,
    meta,
  );
  assert.equal(fixedCount, 1);
  const fixedChain = parseChain(fixed.positionChain);
  const closed = fixedChain?.segments[0];
  assert.ok(closed?.feesEarnedUsd);
  const feesN = Number(closed.feesEarnedUsd.num) / Number(closed.feesEarnedUsd.den);
  const startN = Number(startUsd.num) / Number(startUsd.den);
  assert.ok(feesN < startN * 0.2);
});

test("mergeAutomationOnPatch disables reinvest when auto-rebalance is turned off", () => {
  const merged = mergeAutomationOnPatch({
    existing: {
      autoRebalance: { enabled: true, reinvest: { enabled: true, thresholdPct: 20 } },
    },
    incoming: { autoRebalance: { enabled: false } },
    chainId: CHAIN_ID,
    nftTokenId: "1",
  });
  const auto = merged.autoRebalance as { enabled: boolean; reinvest: { enabled: boolean; thresholdPct: number } };
  assert.equal(auto.enabled, false);
  assert.equal(auto.reinvest.enabled, false);
  // threshold preserved (only enabled flips)
  assert.equal(auto.reinvest.thresholdPct, 20);
});

test("mergeAutomationOnPatch keeps reinvest enabled when auto-rebalance stays on", () => {
  const merged = mergeAutomationOnPatch({
    existing: {
      autoRebalance: { enabled: true, reinvest: { enabled: true, thresholdPct: 20 } },
    },
    incoming: { autoRebalance: { enabled: true, reinvest: { enabled: true, thresholdPct: 30 } } },
    chainId: CHAIN_ID,
    nftTokenId: "1",
  });
  const auto = merged.autoRebalance as { enabled: boolean; reinvest: { enabled: boolean; thresholdPct: number } };
  assert.equal(auto.enabled, true);
  assert.equal(auto.reinvest.enabled, true);
  assert.equal(auto.reinvest.thresholdPct, 30);
});

test("mergeAutomationOnPatch clamps bufferTicks when inside-buffer enabled", () => {
  const merged = mergeAutomationOnPatch({
    existing: {
      autoRebalance: {
        enabled: true,
        bufferInsideEnabled: true,
        bufferTicks: 100,
        ticksBelowPrice: 60,
        ticksAbovePrice: 60,
      },
    },
    incoming: {},
    chainId: CHAIN_ID,
    nftTokenId: "1",
  });
  const auto = merged.autoRebalance as { bufferTicks: number };
  assert.equal(auto.bufferTicks, 12);
});

test("applyPerformanceAfterSync: zero-liquidity mint must not append chain segment (debug repro)", () => {
  const { previousSyncSnapshot } = makeCloseOpenSnapshots();
  const zeroMintSync = {
    ...previousSyncSnapshot,
    amount0: "0",
    amount1: "0",
    liquidity: "0",
    uncollectedFees0: "0",
    uncollectedFees1: "0",
  };
  const automation = {
    ...baseAutomation(previousSyncSnapshot),
    syncSnapshot: zeroMintSync,
    rebalanceInFlight: true,
    recoveryPending: true,
  };
  const beforeCount = parseChain(automation.positionChain)?.segments.length ?? 0;

  const out = applyPerformanceAfterSync({
    automation,
    chainId: CHAIN_ID,
    nftTokenId: "200",
    syncedAt: "2025-01-02T00:00:00.000Z",
    previousSyncSnapshot,
    tokenMeta: meta,
  });

  const afterCount = parseChain(out.positionChain)?.segments.length ?? 0;
  assert.equal(
    afterCount,
    beforeCount,
    "zero-liquidity mint sync must not create fake chain history segments",
  );
});

test("pruneFailedRebalanceZeroSegments removes closed $0 rebalance segments", () => {
  const { previousSyncSnapshot } = makeCloseOpenSnapshots();
  const automation = baseAutomation(previousSyncSnapshot);
  const chain = parseChain(automation.positionChain)!;
  const segments = [
    ...chain.segments.map((s) => ({
      ...s,
      endedAt: "2025-01-02T00:00:00.000Z",
      endUsd: { num: "9903", den: "100" },
      closeReason: "rebalance" as const,
    })),
    {
      nftTokenId: "201",
      startedAt: "2025-01-02T00:00:01.000Z",
      endedAt: "2025-01-02T00:00:02.000Z",
      startUsd: { num: "0", den: "1" },
      endUsd: { num: "0", den: "1" },
      feesEarnedUsd: null,
      ilPctAtClose: null,
      valueChangePctAtClose: null,
      principalChangePctAtClose: null,
      netBalanceChangePctAtClose: null,
      closeSyncSnapshot: null,
      feeReturnPct: null,
      feeApr: null,
      closeReason: "rebalance" as const,
      hiddenByUserAt: null,
    },
    {
      nftTokenId: "202",
      startedAt: "2025-01-02T00:00:02.000Z",
      endedAt: null,
      startUsd: { num: "0", den: "1" },
      endUsd: null,
      feesEarnedUsd: null,
      ilPctAtClose: null,
      valueChangePctAtClose: null,
      principalChangePctAtClose: null,
      netBalanceChangePctAtClose: null,
      closeSyncSnapshot: null,
      feeReturnPct: null,
      feeApr: null,
      closeReason: null,
      hiddenByUserAt: null,
    },
  ];
  const withJunk = {
    ...automation,
    positionChain: serializeChain({ ...chain, segments }),
  };
  const pruned = pruneFailedRebalanceZeroSegments(withJunk);
  const prunedChain = parseChain(pruned.positionChain);
  assert.ok(prunedChain);
  assert.equal(prunedChain.segments.length, 2);
  assert.ok(prunedChain.segments.some((s) => s.nftTokenId === "100"));
  assert.ok(prunedChain.segments.some((s) => s.nftTokenId === "202"));
  assert.ok(!prunedChain.segments.some((s) => s.nftTokenId === "201"));
});
