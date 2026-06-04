import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRebalanceMintDesiredAmounts,
  computeAutoRebalanceTickRange,
  parseAutoRebalanceSettings,
  shouldTriggerAutoRebalance,
} from "../src/services/uniswap/autoRebalance.ts";

test("parseAutoRebalanceSettings normalizes missing and invalid values", () => {
  const parsed = parseAutoRebalanceSettings({
    autoRebalance: {
      enabled: true,
      bufferTicks: "7",
      ticksBelowPrice: 25.9,
      ticksAbovePrice: -3,
    },
  });
  assert.deepEqual(parsed, {
    enabled: true,
    bufferTicks: 7,
    bufferInsideEnabled: false,
    ticksBelowPrice: 25,
    ticksAbovePrice: 0,
    preMintSwapMode: "heuristic",
    reinvest: { enabled: false, thresholdPct: 1 },
  });
});

test("parseAutoRebalanceSettings accepts exact pre-mint mode", () => {
  const parsed = parseAutoRebalanceSettings({
    autoRebalance: {
      enabled: true,
      bufferTicks: 4,
      ticksBelowPrice: 100,
      ticksAbovePrice: 200,
      preMintSwapMode: "exact",
    },
  });
  assert.equal(parsed.preMintSwapMode, "exact");
});

test("shouldTriggerAutoRebalance triggers inside buffer near in-range boundary", () => {
  const auto = {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: true,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  const inRangeNearLower = { tickLower: 100, tickUpper: 200, poolTick: 105, tickSpacing: 5 };
  assert.equal(shouldTriggerAutoRebalance(auto, inRangeNearLower), true);
  const inRangeCenter = { tickLower: 100, tickUpper: 200, poolTick: 150, tickSpacing: 5 };
  assert.equal(shouldTriggerAutoRebalance(auto, inRangeCenter), false);
});

test("shouldTriggerAutoRebalance with inside buffer triggers on any out-of-range price", () => {
  const auto = {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: true,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 201, tickSpacing: 5 }),
    true,
  );
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 205, tickSpacing: 5 }),
    true,
  );
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 210, tickSpacing: 5 }),
    true,
  );
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 95, tickSpacing: 5 }),
    true,
  );
});

test("shouldTriggerAutoRebalance respects buffer and out-of-range distance", () => {
  const auto = {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: false,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 205, tickSpacing: 5 }),
    false,
  );
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 210, tickSpacing: 5 }),
    true,
  );
});

test("computeAutoRebalanceTickRange aligns to tick spacing", () => {
  const auto = {
    enabled: true,
    bufferTicks: 0,
    bufferInsideEnabled: false,
    ticksBelowPrice: 63,
    ticksAbovePrice: 67,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  const range = computeAutoRebalanceTickRange(
    { tickLower: 0, tickUpper: 0, poolTick: 105, tickSpacing: 10 },
    auto,
  );
  assert.deepEqual(range, { tickLower: 40, tickUpper: 170 });
});

test("computeRebalanceMintDesiredAmounts uses principal plus uncollected fees", () => {
  const out = computeRebalanceMintDesiredAmounts({
    amount0: "1000",
    amount1: "2000",
    uncollectedFees0: "30",
    uncollectedFees1: "40",
    tokensOwed0: "5",
    tokensOwed1: "6",
  });
  assert.deepEqual(out, {
    amount0Desired: 1030n,
    amount1Desired: 2040n,
  });
});

test("computeRebalanceMintDesiredAmounts falls back to legacy tokensOwed fees", () => {
  const out = computeRebalanceMintDesiredAmounts({
    amount0: "10",
    amount1: "20",
    tokensOwed0: "3",
    tokensOwed1: "4",
  });
  assert.deepEqual(out, {
    amount0Desired: 13n,
    amount1Desired: 24n,
  });
});

test("shouldTriggerAutoRebalance triggers inside buffer when close to boundary in range", () => {
  const auto = {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: true,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 105, tickSpacing: 5 }),
    true,
  );
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 115, tickSpacing: 5 }),
    false,
  );
});

test("shouldTriggerAutoRebalance inside buffer disabled uses only outside buffer", () => {
  const auto = {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: false,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic" as const,
    reinvest: { enabled: false, thresholdPct: 1 },
  };
  assert.equal(
    shouldTriggerAutoRebalance(auto, { tickLower: 100, tickUpper: 200, poolTick: 105, tickSpacing: 5 }),
    false,
  );
});

test("computeRebalanceMintDesiredAmounts returns zeros for missing values", () => {
  const out = computeRebalanceMintDesiredAmounts({});
  assert.deepEqual(out, {
    amount0Desired: 0n,
    amount1Desired: 0n,
  });
});
