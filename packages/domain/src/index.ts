import { type Address, getAddress } from "viem";

/** Uniswap v3: token0 < token1 by address (lexicographic hex). */
export function sortTokens(a: Address, b: Address): [Address, Address] {
  const A = getAddress(a);
  const B = getAddress(b);
  return A.toLowerCase() < B.toLowerCase() ? [A, B] : [B, A];
}

export {
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  invertPriceDisplay,
  MAX_TICK,
  MIN_TICK,
  priceDisplayAtSqrtPriceX96,
  priceDisplayAtTick,
  priceDisplayFromRational,
  priceMarkerPercent,
  type PriceDisplay,
  type PriceMarkerResult,
} from "./uniswapV3.js";
export {
  resolveStableSide,
  spotHuman1Per0Rational,
  stablecoinHumanEquivalent,
  type StableSide,
} from "./positionStableUsd.js";
export {
  deriveMintAmountsForBalances,
  planRebalancePreMintSwap,
  requiredAmount0ForAmount1,
  requiredAmount1ForAmount0,
  REBALANCE_RATIO_DUST_WEI,
  type PlanRebalancePreMintSwapParams,
  type RebalanceMintAmountsForBalances,
  type RebalancePreMintSwapPlan,
} from "./rebalancePreMintSwap.js";
export {
  AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
  AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
  AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
  parseArusMintAutoDefaults,
  resolveSuggestedAutoRebalanceTicks,
  type ArusMintAutoDefaults,
} from "./autoRebalanceDefaults.js";
