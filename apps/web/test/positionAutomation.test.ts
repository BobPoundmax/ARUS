import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNextAutomation,
  buildSettingsDraftFromAutomation,
  resolveAutoRebalancePatch,
} from "../src/lib/positionAutomation.ts";

test("resolveAutoRebalancePatch prefers draft over persisted and suggested", () => {
  const automation = {
    arusMintAutoDefaults: {
      ticksBelowPrice: 100,
      ticksAbovePrice: 200,
      bufferTicks: 50,
    },
    autoRebalance: {
      bufferTicks: 40,
      bufferInsideEnabled: false,
      ticksBelowPrice: 10,
      ticksAbovePrice: 20,
      reinvest: { enabled: false, thresholdPct: 5 },
    },
  };
  const result = resolveAutoRebalancePatch(automation, {
    bufferTicks: "25",
    bufferInsideEnabled: false,
    ticksBelowPrice: "11",
    ticksAbovePrice: "22",
    preMintSwapMode: "exact",
    reinvestEnabled: true,
    reinvestThresholdPct: "3",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.resolved.bufferTicks, 25);
  assert.equal(result.resolved.bufferInsideEnabled, false);
  assert.equal(result.resolved.ticksBelowPrice, 11);
  assert.equal(result.resolved.ticksAbovePrice, 22);
  assert.equal(result.resolved.preMintSwapMode, "exact");
  assert.equal(result.resolved.reinvestEnabled, true);
  assert.equal(result.resolved.reinvestThresholdPct, 3);
});

test("resolveAutoRebalancePatch falls back to persisted then suggested", () => {
  const automation = {
    arusMintAutoDefaults: {
      ticksBelowPrice: 100,
      ticksAbovePrice: 200,
      bufferTicks: 50,
    },
    autoRebalance: {
      bufferTicks: 30,
      bufferInsideEnabled: true,
      ticksBelowPrice: 15,
      ticksAbovePrice: 25,
      preMintSwapMode: "heuristic",
      reinvest: { enabled: true, thresholdPct: 7 },
    },
  };
  const result = resolveAutoRebalancePatch(automation);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.resolved.bufferTicks, 4);
  assert.equal(result.bufferWasClamped, true);
  assert.equal(result.resolved.bufferInsideEnabled, true);
  assert.equal(result.resolved.ticksBelowPrice, 15);
  assert.equal(result.resolved.ticksAbovePrice, 25);
  assert.equal(result.resolved.reinvestEnabled, true);
  assert.equal(result.resolved.reinvestThresholdPct, 7);
});

test("buildNextAutomation can persist buffer settings without enabling reinvest", () => {
  const automation = buildNextAutomation(
    { autoRebalance: { enabled: false, reinvest: { enabled: true, thresholdPct: 2 } } },
    {
      enabled: false,
      bufferTicks: 25,
      bufferInsideEnabled: true,
      ticksBelowPrice: 10,
      ticksAbovePrice: 20,
      reinvestEnabled: false,
      reinvestThresholdPct: 2,
    },
  );
  const auto = automation.autoRebalance as Record<string, unknown>;
  assert.equal(auto.enabled, false);
  assert.equal(auto.bufferTicks, 25);
  assert.equal(auto.bufferInsideEnabled, true);
  assert.deepEqual(auto.reinvest, { enabled: false, thresholdPct: 2 });
});

test("buildSettingsDraftFromAutomation uses suggested buffer when unset", () => {
  const draft = buildSettingsDraftFromAutomation({
    arusMintAutoDefaults: {
      ticksBelowPrice: 100,
      ticksAbovePrice: 200,
      bufferTicks: 50,
    },
  });
  assert.equal(draft.bufferTicks, "50");
  assert.equal(draft.ticksBelowPrice, "100");
  assert.equal(draft.ticksAbovePrice, "200");
});
