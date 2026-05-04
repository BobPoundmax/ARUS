import {
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  MAX_TICK,
  MIN_TICK,
} from "./uniswapV3.js";

const UINT256_MAX = (1n << 256n) - 1n;
/** Ignore sub-wei-level drift between counterparty helpers and liquidity round-trips. */
export const REBALANCE_RATIO_DUST_WEI = 3n;

export type FullWalletRemainderDecision =
  | { kind: "mint_only" }
  | { kind: "swap_exact_in"; tokenInIsToken0: boolean; amountIn: bigint };

export type RebalancePreMintSwapPlan = {
  /** When true, swap sells token0 for token1; when false, sells token1 for token0. */
  tokenInIsToken0: boolean;
  amountIn: bigint;
  amount0Desired: bigint;
  amount1Desired: bigint;
};

export type PlanRebalancePreMintSwapParams = {
  total0: bigint;
  total1: bigint;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint;
  ticksBelow: number;
  ticksAbove: number;
};

export type RebalanceMintAmountsForBalances = {
  amount0Desired: bigint;
  amount1Desired: bigint;
  liquidity: bigint;
};

function amount1ForAmount0(
  sqrtP: bigint,
  sqrtL: bigint,
  sqrtU: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
): bigint {
  const L = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0, UINT256_MAX);
  const { amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, L);
  return amount1;
}

function amount0ForAmount1(
  sqrtP: bigint,
  sqrtL: bigint,
  sqrtU: bigint,
  tickLower: number,
  tickUpper: number,
  amount1: bigint,
): bigint {
  const L = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, UINT256_MAX, amount1);
  const { amount0 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, L);
  return amount0;
}

export function requiredAmount1ForAmount0(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
): bigint | null {
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) return null;
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) return null;
  if (sqrtP <= 0n || amount0 < 0n) return null;
  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  return amount1ForAmount0(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, amount0);
}

export function requiredAmount0ForAmount1(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount1: bigint,
): bigint | null {
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) return null;
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) return null;
  if (sqrtP <= 0n || amount1 < 0n) return null;
  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  return amount0ForAmount1(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, amount1);
}

export function deriveMintAmountsForBalances(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  balance0: bigint,
  balance1: bigint,
): RebalanceMintAmountsForBalances | null {
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) return null;
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) return null;
  if (sqrtP <= 0n || balance0 < 0n || balance1 < 0n) return null;
  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  const liquidity = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, balance0, balance1);
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
  return { amount0Desired: amount0, amount1Desired: amount1, liquidity };
}

/**
 * Given max-LP mint amounts under current sqrt price and ticks, leftover on one side is idle.
 * Swap that entire leftover (full utilization intent) rather than tick-offset fraction of totals.
 */
export function planFullWalletRemainderSwapSizing(
  balance0: bigint,
  balance1: bigint,
  derived: RebalanceMintAmountsForBalances,
): FullWalletRemainderDecision | null {
  let rem0 = balance0 >= derived.amount0Desired ? balance0 - derived.amount0Desired : 0n;
  let rem1 = balance1 >= derived.amount1Desired ? balance1 - derived.amount1Desired : 0n;
  if (balance0 < 0n || balance1 < 0n) return null;
  if (rem0 <= REBALANCE_RATIO_DUST_WEI && rem1 <= REBALANCE_RATIO_DUST_WEI) {
    return { kind: "mint_only" };
  }
  let tokenInIsToken0: boolean;
  let amountIn: bigint;
  if (rem0 > REBALANCE_RATIO_DUST_WEI && rem1 <= REBALANCE_RATIO_DUST_WEI) {
    tokenInIsToken0 = true;
    amountIn = rem0;
  } else if (rem1 > REBALANCE_RATIO_DUST_WEI && rem0 <= REBALANCE_RATIO_DUST_WEI) {
    tokenInIsToken0 = false;
    amountIn = rem1;
  } else if (rem0 >= rem1) {
    tokenInIsToken0 = true;
    amountIn = rem0;
  } else {
    tokenInIsToken0 = false;
    amountIn = rem1;
  }
  if (amountIn <= 0n) return null;
  return { kind: "swap_exact_in", tokenInIsToken0, amountIn };
}

/**
 * Plan an exact-in swap + mint amounts for rebalance, using the same tick-share heuristic as
 * the create-position pre-mint swap (ticks below / (below + above) when selling the surplus leg).
 */
export function planRebalancePreMintSwap(p: PlanRebalancePreMintSwapParams): RebalancePreMintSwapPlan | null {
  const { total0, total1, tickLower, tickUpper, sqrtPriceX96, ticksBelow, ticksAbove } = p;
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) return null;
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) return null;

  const od = Math.max(0, Math.trunc(ticksBelow));
  const ou = Math.max(0, Math.trunc(ticksAbove));
  const denom = od + ou;
  if (denom <= 0) return null;

  if (sqrtPriceX96 <= 0n) return null;

  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  const sqrtP = sqrtPriceX96;

  const need1 = amount1ForAmount0(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, total0);
  const need0 = amount0ForAmount1(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, total1);

  if (total1 > need1 + REBALANCE_RATIO_DUST_WEI) {
    const swapIn = (total1 * BigInt(od)) / BigInt(denom);
    if (swapIn <= 0n) return null;
    const mint1 = total1 - swapIn;
    if (mint1 <= 0n) return null;
    const mint0 = amount0ForAmount1(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, mint1);
    if (mint0 <= 0n && mint1 <= 0n) return null;
    return {
      tokenInIsToken0: false,
      amountIn: swapIn,
      amount0Desired: mint0,
      amount1Desired: mint1,
    };
  }

  if (total0 > need0 + REBALANCE_RATIO_DUST_WEI) {
    const swapIn = (total0 * BigInt(ou)) / BigInt(denom);
    if (swapIn <= 0n) return null;
    const mint0 = total0 - swapIn;
    if (mint0 <= 0n) return null;
    const mint1 = amount1ForAmount0(sqrtP, sqrtL, sqrtU, tickLower, tickUpper, mint0);
    if (mint0 <= 0n && mint1 <= 0n) return null;
    return {
      tokenInIsToken0: true,
      amountIn: swapIn,
      amount0Desired: mint0,
      amount1Desired: mint1,
    };
  }

  return null;
}
