import { describe, expect, it } from "vitest";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "./uniswapV3.js";
import {
  deriveMintAmountsForBalances,
  planFullWalletRemainderSwapSizing,
  planRebalancePreMintSwap,
  requiredAmount0ForAmount1,
  requiredAmount1ForAmount0,
} from "./rebalancePreMintSwap.js";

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

  it("full-wallet remainder proposes swap on token1 excess after two-sided derive", () => {
    const sqrtP = getSqrtRatioAtTick(0);
    const tickLower = -12_000;
    const tickUpper = 12_000;
    const liquidity = 10n ** 18n;
    const base = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    const balance0 = base.amount0;
    const balance1 = base.amount1 * 3n;
    const derived = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, balance0, balance1);
    expect(derived).not.toBeNull();
    const decision = planFullWalletRemainderSwapSizing(balance0, balance1, derived!);
    expect(decision).not.toBeNull();
    expect(decision!.kind).toBe("swap_exact_in");
    expect(decision).toMatchObject({ tokenInIsToken0: false });
    expect((decision as { kind: "swap_exact_in" }).amountIn).toBeGreaterThan(0n);
  });

  it("full-wallet remainder is mint_only when derive already uses both legs", () => {
    const sqrtP = getSqrtRatioAtTick(0);
    const tickLower = -12_000;
    const tickUpper = 12_000;
    const liquidity = 10n ** 18n;
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    const derived = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, amount0, amount1);
    expect(derived).not.toBeNull();
    const decision = planFullWalletRemainderSwapSizing(amount0, amount1, derived!);
    expect(decision!.kind).toBe("mint_only");
  });

  it("returns counterpart amount helpers for valid inputs", () => {
    const liquidity = 10n ** 16n;
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
    const need1 = requiredAmount1ForAmount0(sqrtP, tickLower, tickUpper, amount0);
    const need0 = requiredAmount0ForAmount1(sqrtP, tickLower, tickUpper, amount1);
    expect(need1).not.toBeNull();
    expect(need0).not.toBeNull();
    expect(need1!).toBeGreaterThan(0n);
    expect(need0!).toBeGreaterThan(0n);
  });

  it("derives mint amounts that never exceed balances", () => {
    const derived = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, 5_000_000n, 9_000_000n);
    expect(derived).not.toBeNull();
    expect(derived!.amount0Desired).toBeLessThanOrEqual(5_000_000n);
    expect(derived!.amount1Desired).toBeLessThanOrEqual(9_000_000n);
    expect(derived!.liquidity).toBeGreaterThan(0n);
  });
});
