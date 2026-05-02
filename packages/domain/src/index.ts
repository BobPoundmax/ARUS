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
  MAX_TICK,
  MIN_TICK,
  priceDisplayAtTick,
} from "./uniswapV3.js";
export {
  deriveMintAmountsForBalances,
  planRebalancePreMintSwap,
  requiredAmount0ForAmount1,
  requiredAmount1ForAmount0,
  type PlanRebalancePreMintSwapParams,
  type RebalanceMintAmountsForBalances,
  type RebalancePreMintSwapPlan,
} from "./rebalancePreMintSwap.js";
