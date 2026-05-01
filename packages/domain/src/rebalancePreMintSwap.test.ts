import { describe, expect, it } from "vitest";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "./uniswapV3.js";
import { planRebalancePreMintSwap } from "./rebalancePreMintSwap.js";

describe("planRebalancePreMintSwap", () => {
  const tickLower = -12_000;
  const tickUpper = 12_000;
  const sqrtP = getSqrtRatioAtTick(0);

  it("returns null when ticksBelow + ticksAbove is zero", () => {
    expect(
      planRebalancePreMintSwap({
        total0: 1n,
        total1: 1n,
        tickLower,
        tickUpper,
        sqrtPriceX96: sqrtP,
        ticksBelow: 0,
        ticksAbove: 0,
      }),
    ).toBeNull();
  });

  it("returns null when the aggregate balances already match the range ratio", () => {
    const liquidity = 10n ** 18n;
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    expect(
      planRebalancePreMintSwap({
        total0: amount0,
        total1: amount1,
        tickLower,
        tickUpper,
        sqrtPriceX96: sqrtP,
        ticksBelow: 100,
        ticksAbove: 100,
      }),
    ).toBeNull();
  });

  it("plans selling token1 when token1 is in excess", () => {
    const liquidity = 10n ** 18n;
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    const plan = planRebalancePreMintSwap({
      total0: amount0,
      total1: amount1 * 2n,
      tickLower,
      tickUpper,
      sqrtPriceX96: sqrtP,
      ticksBelow: 300,
      ticksAbove: 300,
    });
    expect(plan).not.toBeNull();
    expect(plan!.tokenInIsToken0).toBe(false);
    expect(plan!.amountIn).toBeGreaterThan(0n);
    expect(plan!.amount0Desired).toBeGreaterThan(0n);
    expect(plan!.amount1Desired).toBeGreaterThan(0n);
  });

  it("plans selling token0 when token0 is in excess", () => {
    const liquidity = 10n ** 18n;
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    const plan = planRebalancePreMintSwap({
      total0: amount0 * 2n,
      total1: amount1,
      tickLower,
      tickUpper,
      sqrtPriceX96: sqrtP,
      ticksBelow: 300,
      ticksAbove: 300,
    });
    expect(plan).not.toBeNull();
    expect(plan!.tokenInIsToken0).toBe(true);
    expect(plan!.amountIn).toBeGreaterThan(0n);
  });
});
