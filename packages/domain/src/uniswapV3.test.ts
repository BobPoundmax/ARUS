import { describe, expect, it } from "vitest";
import {
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  invertPriceDisplay,
  computeRangeBarBufferLayout,
  priceDisplayAtSqrtPriceX96,
  priceDisplayAtTick,
  priceMarkerPercent,
} from "./uniswapV3.js";

describe("getLiquidityForAmounts", () => {
  it("round-trips with getAmountsForLiquidity when price is inside the range", () => {
    const tickLower = -12_000;
    const tickUpper = 12_000;
    const poolTick = 0;
    const sqrtP = getSqrtRatioAtTick(poolTick);
    const sqrtL = getSqrtRatioAtTick(tickLower);
    const sqrtU = getSqrtRatioAtTick(tickUpper);
    const liquidity = 10_000_000_000_000_000n;

    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    expect(amount0 > 0n || amount1 > 0n).toBe(true);

    const liquidityBack = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0, amount1);
    const diff = liquidity > liquidityBack ? liquidity - liquidityBack : liquidityBack - liquidity;
    expect(diff <= 1n).toBe(true);
  });

  it("uses only amount0 when price is on the lower side of the range", () => {
    const tickLower = -100;
    const tickUpper = 100;
    const poolTick = -200;
    const sqrtP = getSqrtRatioAtTick(poolTick);
    const sqrtL = getSqrtRatioAtTick(tickLower);
    const sqrtU = getSqrtRatioAtTick(tickUpper);
    const amount0 = 1_000_000_000_000_000_000n;
    const amount1 = 0n;

    const L = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0, amount1);
    const { amount0: a0, amount1: a1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, L);
    expect(a1).toBe(0n);
    expect(a0 <= amount0).toBe(true);
  });
});

describe("price display and range marker", () => {
  const dec0 = 18;
  const dec1 = 6;
  const sym0 = "WETH";
  const sym1 = "USDC";

  it("priceDisplayAtSqrtPriceX96 matches priceDisplayAtTick at same sqrt", () => {
    const tick = 0;
    const sqrt = getSqrtRatioAtTick(tick);
    const fromTick = priceDisplayAtTick(tick, dec0, dec1, sym0, sym1);
    const fromSqrt = priceDisplayAtSqrtPriceX96(sqrt, dec0, dec1, sym0, sym1);
    expect(fromTick).not.toBeNull();
    expect(fromSqrt).not.toBeNull();
    expect(fromSqrt!.valueStr).toBe(fromTick!.valueStr);
    expect(fromSqrt!.quoteSymbol).toBe(fromTick!.quoteSymbol);
    expect(fromSqrt!.baseSymbol).toBe(fromTick!.baseSymbol);
  });

  it("invertPriceDisplay swaps quote/base", () => {
    const p = priceDisplayAtTick(0, dec0, dec1, sym0, sym1);
    expect(p).not.toBeNull();
    const inv = invertPriceDisplay(p!);
    expect(inv).not.toBeNull();
    expect(inv!.quoteSymbol).toBe(p!.baseSymbol);
    expect(inv!.baseSymbol).toBe(p!.quoteSymbol);
    const back = invertPriceDisplay(inv!);
    expect(back!.valueStr).toBe(p!.valueStr);
  });

  it("priceMarkerPercent at bounds and midpoint", () => {
    const lo = priceDisplayAtTick(-1000, dec0, dec1, sym0, sym1)!;
    const hi = priceDisplayAtTick(1000, dec0, dec1, sym0, sym1)!;
    const midTick = 0;
    const cur = priceDisplayAtTick(midTick, dec0, dec1, sym0, sym1)!;

    const atLo = priceMarkerPercent(lo, hi, lo);
    expect(atLo).toEqual({ position: 0, outOfRange: false });

    const atHi = priceMarkerPercent(lo, hi, hi);
    expect(atHi).toEqual({ position: 100, outOfRange: false });

    const mid = priceMarkerPercent(lo, hi, cur);
    expect(mid).not.toBeNull();
    expect(mid!.position).toBeGreaterThan(0);
    expect(mid!.position).toBeLessThan(100);
    expect(mid!.outOfRange).toBe(false);
  });

  it("priceMarkerPercent clamps and flags out of range", () => {
    const lo = priceDisplayAtTick(0, dec0, dec1, sym0, sym1)!;
    const hi = priceDisplayAtTick(500, dec0, dec1, sym0, sym1)!;
    const below = priceDisplayAtTick(-500, dec0, dec1, sym0, sym1)!;
    const r = priceMarkerPercent(lo, hi, below);
    expect(r).toEqual({ position: 0, outOfRange: true });
  });

  it("computeRangeBarBufferLayout returns null for zero buffer", () => {
    const layout = computeRangeBarBufferLayout({
      tickLower: -1000,
      tickUpper: 1000,
      bufferTicks: 0,
      decimals0: dec0,
      decimals1: dec1,
      symbol0: sym0,
      symbol1: sym1,
    });
    expect(layout).toBeNull();
  });

  it("computeRangeBarBufferLayout places zones on extended scale", () => {
    const tickLower = -1000;
    const tickUpper = 1000;
    const bufferTicks = 100;
    const layout = computeRangeBarBufferLayout({
      tickLower,
      tickUpper,
      bufferTicks,
      decimals0: dec0,
      decimals1: dec1,
      symbol0: sym0,
      symbol1: sym1,
    });
    expect(layout).not.toBeNull();
    expect(layout!.outsideLeft.left).toBe(0);
    expect(layout!.outsideRight.left + layout!.outsideRight.width).toBeCloseTo(100, 5);
    expect(layout!.rangeStartPct).toBeGreaterThan(0);
    expect(layout!.rangeEndPct).toBeLessThan(100);
    expect(layout!.insideLeft.left).toBeCloseTo(layout!.rangeStartPct, 5);
    expect(layout!.insideRight.left + layout!.insideRight.width).toBeCloseTo(layout!.rangeEndPct, 5);
    expect(layout!.boundaryMarksPct).toHaveLength(4);
    expect(layout!.coreWidth).toBeGreaterThan(0);
  });

  it("computeRangeBarBufferLayout orders zones left to right", () => {
    const layout = computeRangeBarBufferLayout({
      tickLower: -500,
      tickUpper: 500,
      bufferTicks: 50,
      decimals0: dec0,
      decimals1: dec1,
      symbol0: sym0,
      symbol1: sym1,
    })!;
    expect(layout.outsideLeft.left).toBeLessThan(layout.insideLeft.left);
    expect(layout.insideLeft.left + layout.insideLeft.width).toBeLessThanOrEqual(
      layout.insideRight.left + 0.01,
    );
    expect(layout.insideRight.left + layout.insideRight.width).toBeLessThanOrEqual(
      layout.outsideRight.left + 0.01,
    );
  });
});
