import { describe, expect, it } from "vitest";
import {
  DEFAULT_REINVEST_THRESHOLD_PCT,
  parseReinvestSettings,
  reinvestFeeThresholdMet,
  reinvestPositionTicksFromSync,
  shouldTriggerReinvest,
  uncollectedFeeAmountsFromSyncSnapshot,
} from "./reinvest.js";

const Q96 = 1n << 96n;
const meta = { symbol0: "WETH", symbol1: "USDC", dec0: 18, dec1: 6 };

describe("reinvest", () => {
  it("parseReinvestSettings defaults", () => {
    expect(parseReinvestSettings(undefined)).toEqual({
      enabled: false,
      thresholdPct: DEFAULT_REINVEST_THRESHOLD_PCT,
    });
    expect(parseReinvestSettings({ enabled: true, thresholdPct: 5 })).toEqual({
      enabled: true,
      thresholdPct: 5,
    });
    expect(parseReinvestSettings({ enabled: true, thresholdPct: 0 }).thresholdPct).toBe(1);
    expect(parseReinvestSettings({ enabled: true, thresholdPct: 150 }).thresholdPct).toBe(100);
  });

  it("uncollectedFeeAmountsFromSyncSnapshot prefers uncollected fields", () => {
    const out = uncollectedFeeAmountsFromSyncSnapshot({
      uncollectedFees0: "10",
      uncollectedFees1: "20",
      tokensOwed0: "1",
      tokensOwed1: "2",
    });
    expect(out).toEqual({ fee0: 10n, fee1: 20n });
  });

  it("reinvestPositionTicksFromSync derives range split", () => {
    expect(
      reinvestPositionTicksFromSync({ tickLower: 100, tickUpper: 200, poolTick: 150 }),
    ).toEqual({ ticksBelow: 50, ticksAbove: 50 });
  });

  it("shouldTriggerReinvest false when out of range", () => {
    const sync = {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 210,
      liquidity: "1000",
      amount0: "1000000000000000000",
      amount1: "2000000",
      uncollectedFees0: "10000000000000000",
      uncollectedFees1: "20000",
      sqrtPriceX96: Q96.toString(),
    };
    expect(
      shouldTriggerReinvest(
        { autoRebalanceEnabled: true, reinvest: { enabled: true, thresholdPct: 1 } },
        sync,
        meta,
      ),
    ).toBe(false);
  });

  it("shouldTriggerReinvest false when fees below threshold", () => {
    const sync = {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      liquidity: "1000",
      amount0: "1000000000000000000",
      amount1: "2000000",
      uncollectedFees0: "1000000000000",
      uncollectedFees1: "100",
      sqrtPriceX96: Q96.toString(),
    };
    expect(reinvestFeeThresholdMet(sync, meta, 5)).toBe(false);
    expect(
      shouldTriggerReinvest(
        { autoRebalanceEnabled: true, reinvest: { enabled: true, thresholdPct: 5 } },
        sync,
        meta,
      ),
    ).toBe(false);
  });

  it("shouldTriggerReinvest true when in range and fees meet threshold", () => {
    const sync = {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      liquidity: "1000",
      amount0: "1000000000000000000",
      amount1: "2000000",
      uncollectedFees0: "10000000000000000",
      uncollectedFees1: "20000",
      sqrtPriceX96: Q96.toString(),
    };
    expect(reinvestFeeThresholdMet(sync, meta, 1)).toBe(true);
    expect(
      shouldTriggerReinvest(
        { autoRebalanceEnabled: true, reinvest: { enabled: true, thresholdPct: 1 } },
        sync,
        meta,
      ),
    ).toBe(true);
  });

  it("shouldTriggerReinvest false when reinvest disabled", () => {
    const sync = {
      tickLower: 100,
      tickUpper: 200,
      poolTick: 150,
      liquidity: "1000",
      amount0: "1000000000000000000",
      amount1: "2000000",
      uncollectedFees0: "10000000000000000",
      uncollectedFees1: "20000",
      sqrtPriceX96: Q96.toString(),
    };
    expect(
      shouldTriggerReinvest(
        { autoRebalanceEnabled: true, reinvest: { enabled: false, thresholdPct: 1 } },
        sync,
        meta,
      ),
    ).toBe(false);
  });
});
