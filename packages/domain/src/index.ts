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
  computeRangeBarBufferLayout,
  priceMarkerPercent,
  priceToScalePercent,
  type ComputeRangeBarBufferLayoutParams,
  type PriceDisplay,
  type PriceMarkerResult,
  type RangeBarBufferLayout,
  type RangeBarZoneSegment,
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
  addUsd,
  annualizeFeePct,
  buildBaselineFromSync,
  computePerformanceMetrics,
  daysBetween,
  feesUncollectedUsdFromSync,
  hodlUsdFromBaseline,
  initialChain,
  initialLedger,
  parseUsdRational,
  pctFromUsdDelta,
  principalUsdFromSync,
  serializeUsdRational,
  simplifyRational,
  syncAmountsFromRecord,
  subUsd,
  updateFeeLedger,
  usdRationalToNumber,
  zeroUsd,
  type ComputedPerformance,
  type PerformanceBaseline,
  type PerformanceLedger,
  type PositionChain,
  type PositionChainSegment,
  type SyncAmountsInput,
  type TokenMeta,
  type UsdRational,
} from "./positionPerformance.js";
export {
  DEFAULT_PLATFORM_FEE_BPS,
  FEE_DROP_FRACTION_BPS,
  initialFeeBillingSnapshot,
  parseFeeBillingSnapshot,
  platformFeeUsd,
  resetFeeBillingWatermark,
  serializeFeeBillingSnapshot,
  shouldTreatAsExternalCollect,
  updateFeeBillingWatermark,
  type FeeBillingSnapshot,
} from "./feeBilling.js";
export {
  computeDelegationSpendCaps,
  delegationCapsFromSyncSnapshot,
  principalAmountsFromSyncSnapshot,
  type DelegationSpendCapsInput,
  type DelegationSpendCapsResult,
} from "./delegationSpendCaps.js";
export {
  nativeUsdPerUnitFromPoolSpot,
  type NativeUsdFromPoolParams,
} from "./nativeUsdFromPool.js";
export {
  applyUsdEstimateBuffer,
  sumGasCostWei,
  txGasCostWei,
  usdCreditBalanceCoversEstimate,
  weiToUsdCreditDebitAmount,
  type GasReceiptLike,
} from "./relayerGasCost.js";
export {
  DEFAULT_REINVEST_THRESHOLD_PCT,
  computeDistanceOutsideRange as computeReinvestDistanceOutsideRange,
  parseReinvestSettings,
  reinvestFeeThresholdMet,
  reinvestPositionTicksFromSync,
  shouldTriggerReinvest,
  uncollectedFeeAmountsFromSyncSnapshot,
  type ReinvestSettings,
  type ReinvestSyncSnapshotLike,
  type ReinvestTriggerInput,
} from "./reinvest.js";
export {
  AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
  AUTO_REBALANCE_FALLBACK_TICKS_ABOVE,
  AUTO_REBALANCE_FALLBACK_TICKS_BELOW,
  parseArusMintAutoDefaults,
  resolveSuggestedAutoRebalanceTicks,
  type ArusMintAutoDefaults,
} from "./autoRebalanceDefaults.js";
export {
  BUFFER_INSIDE_RANGE_FRACTION,
  clampAutoRebalanceBufferSettings,
  computeDistanceInsideToBoundary,
  computeDistanceOutsideRange,
  defaultBufferInsideTicks,
  isPriceInRebalanceBuffer,
  maxBufferInsideTicks,
  shouldTriggerInsideBuffer,
  type AutoRebalanceBufferClampInput,
  type BufferInsideSyncSnapshotLike,
} from "./bufferInside.js";
export {
  comparePositionVolume,
  feeBpsForTier,
  isDowngrade,
  isSlotLimitExceeded,
  maxSlotsForTier,
  PAID_SUBSCRIPTION_TIERS,
  parseSubscriptionTier,
  positionUsdFromSync,
  priceUsdForTier,
  priceUsdForRenewalTier,
  proratedRefundUsd,
  remainingSubscriptionDays,
  subscriptionExpiresAtFromNow,
  subscriptionPlanCatalog,
  SUBSCRIPTION_PERIOD_DAYS,
  tierRank,
  TIER_CONFIG,
  type PaidSubscriptionTier,
  type SubscriptionPlanCatalogEntry,
  type SubscriptionTier,
  type TierConfig,
} from "./subscriptionPlans.js";
