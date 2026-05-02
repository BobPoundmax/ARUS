import { describe, expect, it } from "vitest";
import {
  AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
  AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
  AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
  parseArusMintAutoDefaults,
  resolveSuggestedAutoRebalanceTicks,
} from "./autoRebalanceDefaults.js";

describe("autoRebalanceDefaults", () => {
  it("resolveSuggestedAutoRebalanceTicks returns fallback when block is absent", () => {
    expect(resolveSuggestedAutoRebalanceTicks({})).toEqual({
      ticksBelowPrice: AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
      ticksAbovePrice: AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
      bufferTicks: AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
    });
    expect(resolveSuggestedAutoRebalanceTicks(null)).toEqual({
      ticksBelowPrice: AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
      ticksAbovePrice: AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
      bufferTicks: AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
    });
  });

  it("resolveSuggestedAutoRebalanceTicks returns stored mint defaults when valid", () => {
    const automation = {
      arusMintAutoDefaults: {
        ticksBelowPrice: 120,
        ticksAbovePrice: 240,
        bufferTicks: 50,
      },
    };
    expect(resolveSuggestedAutoRebalanceTicks(automation)).toEqual({
      ticksBelowPrice: 120,
      ticksAbovePrice: 240,
      bufferTicks: 50,
    });
    expect(parseArusMintAutoDefaults(automation)).toEqual({
      ticksBelowPrice: 120,
      ticksAbovePrice: 240,
      bufferTicks: 50,
    });
  });

  it("parseArusMintAutoDefaults returns null when incomplete", () => {
    expect(parseArusMintAutoDefaults({ arusMintAutoDefaults: { ticksBelowPrice: 1 } })).toBeNull();
    expect(parseArusMintAutoDefaults({ arusMintAutoDefaults: { bufferTicks: -1 } })).toBeNull();
  });
});
