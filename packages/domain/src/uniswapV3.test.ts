import { describe, expect, it } from "vitest";
import { getAmountsForLiquidity, getLiquidityForAmounts, getSqrtRatioAtTick } from "./uniswapV3.js";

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
