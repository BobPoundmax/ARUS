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
  parseChain,
  serializeChain,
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
