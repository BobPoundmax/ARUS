import test from "node:test";
import assert from "node:assert/strict";
import {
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
    ticksBelowPrice: 25,
    ticksAbovePrice: 0,
  });
});

test("shouldTriggerAutoRebalance respects buffer and out-of-range distance", () => {
  const auto = { enabled: true, bufferTicks: 10, ticksBelowPrice: 60, ticksAbovePrice: 60 };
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
  const auto = { enabled: true, bufferTicks: 0, ticksBelowPrice: 63, ticksAbovePrice: 67 };
  const range = computeAutoRebalanceTickRange(
    { tickLower: 0, tickUpper: 0, poolTick: 105, tickSpacing: 10 },
    auto,
  );
  assert.deepEqual(range, { tickLower: 40, tickUpper: 170 });
});
