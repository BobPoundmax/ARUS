import { getAddress, type PublicClient } from "viem";
import { getTokens, getUniswapV3Addresses } from "../registry.js";
import {
  deriveMintAmountsForBalances,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  MAX_TICK,
  MIN_TICK,
  parseUsdRational,
  planRebalancePreMintSwap,
  resolveStableSide,
  stablecoinHumanEquivalent,
  usdRationalToNumber,
  type UsdRational,
} from "@arus/domain";
import { erc20Abi } from "./abis.js";
import {
  computeAutoRebalanceTickRange,
  computeRebalanceMintDesiredAmounts,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
} from "./autoRebalance.js";
import {
  encodeApproveCalldata,
  encodeCollectCalldata,
  encodeDecreaseLiquidityCalldata,
  encodeMintCalldata,
} from "./calldata.js";
import { planExactPreMintSwap } from "./preMintSwapPlan.js";
import { MINT_SWAP_SLIPPAGE_BPS, prepareExactInSwapForMint } from "./swapPrepare.js";

export type RebalanceEncodedCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
};

export type BuildRebalanceCallsFailure = { error: string; detail?: string };
export type RebalancePipelineStage = "exit" | "tail";

type RebalanceSwapProposal = { tokenInIsToken0: boolean; amountIn: bigint };

const REBALANCE_MINT_SLIPPAGE_BPS = 50n;

function bigintFromUnknown(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && v.trim().length > 0) {
    try {
      return BigInt(v.trim());
    } catch {
      return 0n;
    }
  }
  return 0n;
}

export async function readWalletTokenBalances(
  publicClient: PublicClient,
  token0: `0x${string}`,
  token1: `0x${string}`,
  owner: `0x${string}`,
): Promise<{ balance0: bigint; balance1: bigint }> {
  const [balance0, balance1] = await Promise.all([
    publicClient.readContract({
      address: token0,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    }),
    publicClient.readContract({
      address: token1,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    }),
  ]);
  return { balance0, balance1 };
}

function sqrtPriceX96FromSnapshot(syncSnapshot: Record<string, unknown>): bigint | null {
  const v = syncSnapshot.sqrtPriceX96;
  if (typeof v === "bigint") return v > 0n ? v : null;
  if (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v > 0) return BigInt(v);
  if (typeof v === "string" && v.trim().length > 0) {
    try {
      const b = BigInt(v.trim());
      return b > 0n ? b : null;
    } catch {
      return null;
    }
  }
  return null;
}

function computeAmountMin(amountDesired: bigint, slippageBps: bigint): bigint {
  if (amountDesired <= 0n) return 0n;
  if (slippageBps <= 0n) return amountDesired;
  if (slippageBps >= 10_000n) return 0n;
  return (amountDesired * (10_000n - slippageBps)) / 10_000n;
}

export type ExitStageResult =
  | { ok: true; calls: RebalanceEncodedCall[] }
  | { ok: true; skipToTail: true }
  | BuildRebalanceCallsFailure;

/**
 * Collect-only when liquidity already zero but tokens still owed on the NFT (e.g. collect failed after decrease).
 */
export function liquidityBigIntFromSyncSnapshot(syncSnapshot: Record<string, unknown> | null | undefined): bigint {
  if (!syncSnapshot) return 0n;
  return bigintFromUnknown(syncSnapshot.liquidity);
}

export function needsCollectOnly(syncSnapshot: Record<string, unknown>): boolean {
  const liq = bigintFromUnknown(syncSnapshot.liquidity);
  if (liq !== 0n) return false;
  const u0 = bigintFromUnknown(syncSnapshot.uncollectedFees0);
  const u1 = bigintFromUnknown(syncSnapshot.uncollectedFees1);
  const t0 = bigintFromUnknown(syncSnapshot.tokensOwed0);
  const t1 = bigintFromUnknown(syncSnapshot.tokensOwed1);
  const owedFees = u0 + u1 > 0n ? u0 + u1 : t0 + t1;
  return owedFees > 0n;
}

export async function buildExitStageCalls(args: {
  chainId: number;
  recipient: `0x${string}`;
  nftTokenId: bigint;
  automation: unknown;
}): Promise<ExitStageResult> {
  const automationObj = args.automation && typeof args.automation === "object" ? (args.automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const liquidity = bigintFromUnknown(syncSnapshot.liquidity);

  if (liquidity > 0n) {
    const calls: RebalanceEncodedCall[] = [
      encodeDecreaseLiquidityCalldata(args.chainId, args.nftTokenId, liquidity, 0n, 0n),
      encodeCollectCalldata(args.chainId, args.nftTokenId, args.recipient),
    ];
    return { ok: true, calls };
  }

  if (needsCollectOnly(syncSnapshot)) {
    return {
      ok: true,
      calls: [encodeCollectCalldata(args.chainId, args.nftTokenId, args.recipient)],
    };
  }

  return { ok: true, skipToTail: true };
}

export type TailTotalsSource = "snapshot" | "proceeds" | "wallet";

export type ExitProceedsTotals = {
  amount0: bigint;
  amount1: bigint;
};

/**
 * Cap position-scoped exit proceeds by wallet balances so tail never spends other positions' tokens.
 */
export function resolveRebalanceTailTotals(
  proceeds: ExitProceedsTotals,
  wallet?: { balance0: bigint; balance1: bigint },
): { total0: bigint; total1: bigint } {
  if (!wallet) {
    return { total0: proceeds.amount0, total1: proceeds.amount1 };
  }
  return {
    total0: proceeds.amount0 <= wallet.balance0 ? proceeds.amount0 : wallet.balance0,
    total1: proceeds.amount1 <= wallet.balance1 ? proceeds.amount1 : wallet.balance1,
  };
}

/** Minimum wallet deployable liquidity vs close estimate before tail mint is deferred (75%). */
export const RECOVERY_WALLET_LAG_MIN_BPS = 7_500n;
const RECOVERY_BUDGET_SCALE_BPS = 10_000n;

function rebalanceTickRangeFromAutomation(
  automation: unknown,
  syncSnapshot: Record<string, unknown>,
): { tickLower: number; tickUpper: number } | BuildRebalanceCallsFailure {
  const auto = parseAutoRebalanceSettings(automation);
  const syncLike = parseSyncSnapshot(automation);
  const computedRange = computeAutoRebalanceTickRange(syncLike, auto);
  const tickLower = computedRange?.tickLower ?? Number(syncSnapshot.tickLower ?? 0);
  const tickUpper = computedRange?.tickUpper ?? Number(syncSnapshot.tickUpper ?? 0);
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) {
    return { error: "invalid_rebalance_tick_range" };
  }
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) {
    return { error: "rebalance_tick_range_out_of_bounds" };
  }
  return { tickLower, tickUpper };
}

function liquidityForAmountPair(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
  amount1: bigint,
): bigint {
  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  return getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0, amount1);
}

/**
 * Recovery tail: wallet may hold a different token mix than saga exit proceeds after a partial swap.
 * Compare deployable liquidity instead of per-token minimums.
 */
export function isRecoveryWalletBalanceLagging(
  proceeds: ExitProceedsTotals,
  wallet: { balance0: bigint; balance1: bigint },
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
): boolean {
  const targetL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, proceeds.amount0, proceeds.amount1);
  if (targetL <= 0n) return false;
  const walletL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, wallet.balance0, wallet.balance1);
  return walletL * 10_000n < targetL * RECOVERY_WALLET_LAG_MIN_BPS;
}

/**
 * Recovery tail budget: start from actual wallet balances, cap to close-sync exit liquidity
 * so mint volume matches the position's estimated close value (not stale saga token splits).
 */
export function resolveRecoveryWalletMintBudget(
  proceeds: ExitProceedsTotals,
  wallet: { balance0: bigint; balance1: bigint },
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
): { total0: bigint; total1: bigint } {
  const targetL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, proceeds.amount0, proceeds.amount1);
  const walletL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, wallet.balance0, wallet.balance1);
  if (targetL <= 0n || walletL <= targetL) {
    return { total0: wallet.balance0, total1: wallet.balance1 };
  }

  let lo = 1n;
  let hi = RECOVERY_BUDGET_SCALE_BPS;
  let best = { total0: wallet.balance0, total1: wallet.balance1 };
  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const total0 = (wallet.balance0 * mid) / RECOVERY_BUDGET_SCALE_BPS;
    const total1 = (wallet.balance1 * mid) / RECOVERY_BUDGET_SCALE_BPS;
    const L = liquidityForAmountPair(sqrtP, tickLower, tickUpper, total0, total1);
    if (L <= targetL) {
      best = { total0, total1 };
      lo = mid + 1n;
    } else {
      if (mid === 0n) break;
      hi = mid - 1n;
    }
  }
  return best;
}

/**
 * After exit txs, derive saga tail proceeds. When the sync-based estimate is far below wallet
 * (missing positionChain / stale snapshot), mint from wallet budget instead of dust amounts.
 */
export function resolveExitProceedsForTailStage(params: {
  snapshotEstimate: ExitProceedsTotals | null;
  wallet: { balance0: bigint; balance1: bigint };
  syncSnapshot: Record<string, unknown>;
  automation: unknown;
}): ExitProceedsTotals | null {
  const { snapshotEstimate, wallet, syncSnapshot, automation } = params;
  if (!snapshotEstimate) {
    if (wallet.balance0 > 0n || wallet.balance1 > 0n) {
      return { amount0: wallet.balance0, amount1: wallet.balance1 };
    }
    return null;
  }

  const tickRange = rebalanceTickRangeFromAutomation(automation, syncSnapshot);
  if ("error" in tickRange) {
    const capped = resolveRebalanceTailTotals(snapshotEstimate, wallet);
    return { amount0: capped.total0, amount1: capped.total1 };
  }
  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);
  if (sqrtP === null) {
    const capped = resolveRebalanceTailTotals(snapshotEstimate, wallet);
    return { amount0: capped.total0, amount1: capped.total1 };
  }

  const { tickLower, tickUpper } = tickRange;
  const targetL = liquidityForAmountPair(
    sqrtP,
    tickLower,
    tickUpper,
    snapshotEstimate.amount0,
    snapshotEstimate.amount1,
  );
  const walletL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, wallet.balance0, wallet.balance1);

  if (targetL <= 0n || targetL * 10_000n < walletL * RECOVERY_WALLET_LAG_MIN_BPS) {
    const budget = resolveRecoveryWalletMintBudget(snapshotEstimate, wallet, sqrtP, tickLower, tickUpper);
    return { amount0: budget.total0, amount1: budget.total1 };
  }

  const capped = resolveRebalanceTailTotals(snapshotEstimate, wallet);
  return { amount0: capped.total0, amount1: capped.total1 };
}

const RECOVERY_MINT_MIN_DEPLOY_BPS = 9_000n;

/** Recovery mint must deploy at least ~90% of close-sync liquidity (guards partial ETH-only mint). */
export function isRecoveryMintUnderdeployed(
  proceeds: ExitProceedsTotals,
  mintLiquidity: bigint,
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
): boolean {
  const targetL = liquidityForAmountPair(sqrtP, tickLower, tickUpper, proceeds.amount0, proceeds.amount1);
  if (targetL <= 0n) return false;
  if (mintLiquidity <= 0n) return true;
  return mintLiquidity * 10_000n < targetL * RECOVERY_MINT_MIN_DEPLOY_BPS;
}

export function isRecoveryMintUnderdeployedForAutomation(
  automation: unknown,
  proceeds: ExitProceedsTotals,
  mintLiquidity: bigint,
): boolean {
  const automationObj =
    automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) return false;
  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);
  if (sqrtP === null) return false;
  const tickRange = rebalanceTickRangeFromAutomation(automation, syncSnapshot);
  if ("error" in tickRange) return false;
  return isRecoveryMintUnderdeployed(
    proceeds,
    mintLiquidity,
    sqrtP,
    tickRange.tickLower,
    tickRange.tickUpper,
  );
}

/** Minimum deployable mint value, as a fraction (basis points) of the original chain deposit. */
export const REBALANCE_MIN_DEPLOY_DEPOSIT_BPS = 1_000n;

type TokenMetaLite = { symbol0: string; symbol1: string; dec0: number; dec1: number };

function tokenMetaFromSyncSnapshot(
  chainId: number,
  syncSnapshot: Record<string, unknown>,
): TokenMetaLite | null {
  const token0 = typeof syncSnapshot.token0 === "string" ? syncSnapshot.token0 : null;
  const token1 = typeof syncSnapshot.token1 === "string" ? syncSnapshot.token1 : null;
  if (!token0 || !token1) return null;
  try {
    const addr0 = getAddress(token0).toLowerCase();
    const addr1 = getAddress(token1).toLowerCase();
    const tokens = getTokens(chainId);
    const row0 = tokens.find((t) => t.address.toLowerCase() === addr0);
    const row1 = tokens.find((t) => t.address.toLowerCase() === addr1);
    if (!row0 || !row1) return null;
    return { symbol0: row0.symbol, symbol1: row1.symbol, dec0: row0.decimals, dec1: row1.decimals };
  } catch {
    return null;
  }
}

/**
 * True when `value` is below `minBps` (basis points) of `base`. Both rationals are non-negative;
 * returns false (does not block) when either is missing or `base` is non-positive.
 */
export function isUsdBelowFraction(
  value: UsdRational | null,
  base: UsdRational | null,
  minBps: bigint = REBALANCE_MIN_DEPLOY_DEPOSIT_BPS,
): boolean {
  if (!value || !base) return false;
  const baseN = usdRationalToNumber(base);
  if (baseN === null || baseN <= 0) return false;
  // value < base * minBps / 10_000  (all values non-negative, dens positive)
  return value.num * base.den * 10_000n < base.num * value.den * minBps;
}

/** Original deposit USD for the chain: chain start preferred, baseline as fallback. */
export function depositUsdFromAutomation(automation: Record<string, unknown> | null): UsdRational | null {
  if (!automation) return null;
  const chain =
    automation.positionChain && typeof automation.positionChain === "object"
      ? (automation.positionChain as Record<string, unknown>)
      : null;
  const chainStart = chain ? parseUsdRational(chain.chainStartUsd) : null;
  if (chainStart) return chainStart;
  const baseline =
    automation.performanceBaseline && typeof automation.performanceBaseline === "object"
      ? (automation.performanceBaseline as Record<string, unknown>)
      : null;
  return baseline ? parseUsdRational(baseline.usd) : null;
}

/**
 * USD value of a (amount0, amount1) pair at the snapshot price, in human stablecoin units.
 * Returns null when token meta / stable side / price are unavailable (caller should skip the guard).
 */
export function deployableUsdFromMintAmounts(
  chainId: number,
  syncSnapshot: Record<string, unknown>,
  amount0: bigint,
  amount1: bigint,
  sqrtP: bigint | null,
): UsdRational | null {
  if (sqrtP === null || sqrtP <= 0n) return null;
  const meta = tokenMetaFromSyncSnapshot(chainId, syncSnapshot);
  if (!meta) return null;
  const side = resolveStableSide(meta.symbol0, meta.symbol1);
  if (!side) return null;
  return stablecoinHumanEquivalent(amount0, amount1, meta.dec0, meta.dec1, sqrtP, side);
}

/**
 * True when the deployable mint value is below `minBps` of the original deposit.
 * Skips (returns false) when deposit USD or deployable USD cannot be determined.
 */
export function isMintBelowDepositThreshold(params: {
  chainId: number;
  automation: Record<string, unknown> | null;
  syncSnapshot: Record<string, unknown>;
  amount0Desired: bigint;
  amount1Desired: bigint;
  sqrtP: bigint | null;
  minBps?: bigint;
}): boolean {
  const minBps = params.minBps ?? REBALANCE_MIN_DEPLOY_DEPOSIT_BPS;
  const deposit = depositUsdFromAutomation(params.automation);
  const deployable = deployableUsdFromMintAmounts(
    params.chainId,
    params.syncSnapshot,
    params.amount0Desired,
    params.amount1Desired,
    params.sqrtP,
  );
  return isUsdBelowFraction(deployable, deposit, minBps);
}

/**
 * True when the position's current principal value is already below the deposit threshold
 * (an existing dust position). Used to stop already-dust positions from re-triggering rebalance.
 * Returns false when nothing is deployed (mid-exit) or when value cannot be determined.
 */
export function isPositionValueBelowDepositThreshold(
  chainId: number,
  automation: Record<string, unknown> | null,
  minBps?: bigint,
): boolean {
  const syncSnapshot =
    automation?.syncSnapshot && typeof automation.syncSnapshot === "object"
      ? (automation.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) return false;
  const mintAmounts = computeRebalanceMintDesiredAmounts(syncSnapshot);
  if (mintAmounts.amount0Desired <= 0n && mintAmounts.amount1Desired <= 0n) return false;
  return isMintBelowDepositThreshold({
    chainId,
    automation,
    syncSnapshot,
    amount0Desired: mintAmounts.amount0Desired,
    amount1Desired: mintAmounts.amount1Desired,
    sqrtP: sqrtPriceX96FromSnapshot(syncSnapshot),
    minBps,
  });
}

async function buildTailCallsFromTotals(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
    total0: bigint;
    total1: bigint;
    /** Recovery tail: optimize swap to deploy full wallet (not tick-share heuristic). */
    forceExactPreMintSwap?: boolean;
  },
): Promise<{ calls: RebalanceEncodedCall[] } | BuildRebalanceCallsFailure> {
  const automationObj = args.automation && typeof args.automation === "object" ? (args.automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const token0 = syncSnapshot.token0 as `0x${string}`;
  const token1 = syncSnapshot.token1 as `0x${string}`;
  const fee = Number(syncSnapshot.fee ?? 0);

  const tickRange = rebalanceTickRangeFromAutomation(args.automation, syncSnapshot);
  if ("error" in tickRange) return tickRange;
  const { tickLower, tickUpper } = tickRange;

  const auto = parseAutoRebalanceSettings(args.automation);

  let total0 = args.total0;
  let total1 = args.total1;
  if (total0 <= 0n && total1 <= 0n) {
    return { error: "rebalance_no_amounts" };
  }

  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);
  const tickShareDenom = auto.ticksBelowPrice + auto.ticksAbovePrice;
  if (tickShareDenom > 0 && sqrtP === null && (total0 > 0n || total1 > 0n)) {
    return { error: "missing_sqrt_price" };
  }

  const { nonfungiblePositionManager, swapRouter02, quoterV2 } = getUniswapV3Addresses(args.chainId);
  let swapPlan: RebalanceSwapProposal | null = null;
  const useExactPreMintSwap = args.forceExactPreMintSwap || auto.preMintSwapMode === "exact";
  if (sqrtP !== null) {
    if (useExactPreMintSwap) {
      const exact = await planExactPreMintSwap(publicClient, {
        token0,
        token1,
        quoterV2,
        fee,
        total0,
        total1,
        sqrtP,
        tickLower,
        tickUpper,
      });
      swapPlan = exact === null ? null : { tokenInIsToken0: exact.tokenInIsToken0, amountIn: exact.amountIn };
    } else {
      const heuristic = planRebalancePreMintSwap({
        total0,
        total1,
        tickLower,
        tickUpper,
        sqrtPriceX96: sqrtP,
        ticksBelow: auto.ticksBelowPrice,
        ticksAbove: auto.ticksAbovePrice,
      });
      if (heuristic !== null) {
        swapPlan = { tokenInIsToken0: heuristic.tokenInIsToken0, amountIn: heuristic.amountIn };
      }
    }
  }

  let amount0Source = total0;
  let amount1Source = total1;

  const calls: RebalanceEncodedCall[] = [];

  if (swapPlan !== null) {
    const tokenIn = swapPlan.tokenInIsToken0 ? token0 : token1;
    const tokenOut = swapPlan.tokenInIsToken0 ? token1 : token0;
    const postExitTokenInBalance = swapPlan.tokenInIsToken0 ? total0 : total1;
    const swapRes = await prepareExactInSwapForMint(publicClient, {
      chainId: args.chainId,
      fee,
      token0,
      token1,
      tokenIn,
      tokenOut,
      amountInRequested: swapPlan.amountIn,
      amount0Desired: 0n,
      amount1Desired: 0n,
      recipient: args.recipient,
      swapRouter02,
      quoterV2,
      slippageBps: MINT_SWAP_SLIPPAGE_BPS,
      overrideTokenInBalance: postExitTokenInBalance,
      reserveTokenInForMint: 0n,
    });
    if (!swapRes.ok) {
      return { error: swapRes.error, detail: swapRes.detail };
    }
    amount0Source = swapPlan.tokenInIsToken0
      ? total0 - swapPlan.amountIn
      : total0 + swapRes.amountOutMin;
    amount1Source = swapPlan.tokenInIsToken0
      ? total1 + swapRes.amountOutMin
      : total1 - swapPlan.amountIn;
    calls.push(...swapRes.calls);
  }

  let amount0Desired = amount0Source;
  let amount1Desired = amount1Source;
  if (sqrtP !== null) {
    const mintPlan = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, amount0Source, amount1Source);
    if (mintPlan === null || mintPlan.liquidity <= 0n) {
      return {
        error: swapPlan !== null ? "rebalance_mint_unavailable_after_swap" : "rebalance_mint_unavailable",
        detail: "deriveMintAmountsForBalances returned no mintable liquidity for current sqrtPrice and tick range",
      };
    }
    amount0Desired = mintPlan.amount0Desired;
    amount1Desired = mintPlan.amount1Desired;
  }

  if (
    isMintBelowDepositThreshold({
      chainId: args.chainId,
      automation: automationObj,
      syncSnapshot,
      amount0Desired,
      amount1Desired,
      sqrtP,
    })
  ) {
    return {
      error: "rebalance_mint_below_deposit_threshold",
      detail: "deployable_usd_below_10pct_of_deposit",
    };
  }

  const amount0Min = computeAmountMin(amount0Desired, REBALANCE_MINT_SLIPPAGE_BPS);
  const amount1Min = computeAmountMin(amount1Desired, REBALANCE_MINT_SLIPPAGE_BPS);

  const ap0 = encodeApproveCalldata(token0, nonfungiblePositionManager, amount0Desired);
  const ap1 = encodeApproveCalldata(token1, nonfungiblePositionManager, amount1Desired);
  calls.push(
    { chainId: args.chainId, to: ap0.to, data: ap0.data, value: ap0.value },
    { chainId: args.chainId, to: ap1.to, data: ap1.data, value: ap1.value },
    encodeMintCalldata(
      args.chainId,
      token0,
      token1,
      fee,
      tickLower,
      tickUpper,
      amount0Desired,
      amount1Desired,
      amount0Min,
      amount1Min,
      args.recipient,
    ),
  );

  return { calls };
}

/**
 * Staged rebalance: `exit` = decrease/collect (or collect-only recovery); `tail` = swap + approvals + mint.
 * For `tail`, use position exit proceeds (snapshot or saga) capped by wallet balances.
 * Recovery jobs use `wallet`: actual balances capped to close liquidity, then pre-mint swap from that mix.
 */
export async function buildRebalancePipelineCalls(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
    stage: RebalancePipelineStage;
    /** Wallet balances after exit — used to cap proceeds, not as the sole mint budget */
    walletBalance0?: bigint;
    walletBalance1?: bigint;
    /** `snapshot`: manual-style totals without wallet cap; `proceeds` (default): exit proceeds + optional wallet cap; `wallet`: recovery — wallet budget capped to close estimate */
    tailTotalsSource?: TailTotalsSource;
    /** When set (worker saga), overrides snapshot-derived exit proceeds */
    exitProceeds0?: bigint;
    exitProceeds1?: bigint;
    /** Worker auto/recovery tail: exact pre-mint swap toward position-scoped budget */
    forceExactPreMintSwap?: boolean;
  },
): Promise<{ calls: RebalanceEncodedCall[]; endsWithMint: boolean } | BuildRebalanceCallsFailure> {
  if (args.stage === "exit") {
    const exit = await buildExitStageCalls(args);
    if ("error" in exit) return exit;
    if ("skipToTail" in exit && exit.skipToTail) {
      return { error: "exit_stage_nothing_pending", detail: "use_tail_stage" };
    }
    if (!("calls" in exit)) return { error: "exit_stage_invalid" };
    return { calls: exit.calls, endsWithMint: false };
  }

  const automationObj = args.automation && typeof args.automation === "object" ? (args.automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const tickRange = rebalanceTickRangeFromAutomation(args.automation, syncSnapshot);
  if ("error" in tickRange) return tickRange;
  const { tickLower, tickUpper } = tickRange;
  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);

  let total0: bigint;
  let total1: bigint;
  if (args.tailTotalsSource === "snapshot") {
    const m = computeRebalanceMintDesiredAmounts(syncSnapshot);
    total0 = m.amount0Desired;
    total1 = m.amount1Desired;
  } else if (args.tailTotalsSource === "wallet") {
    if (args.walletBalance0 === undefined || args.walletBalance1 === undefined) {
      return { error: "missing_wallet_balances" };
    }
    const wallet = { balance0: args.walletBalance0, balance1: args.walletBalance1 };
    if (args.exitProceeds0 !== undefined && args.exitProceeds1 !== undefined && sqrtP !== null) {
      const proceeds = { amount0: args.exitProceeds0, amount1: args.exitProceeds1 };
      if (proceeds.amount0 > wallet.balance0 || proceeds.amount1 > wallet.balance1) {
        return { error: "recovery_wallet_balance_lagging", detail: "wait_for_exit_settlement" };
      }
      if (isRecoveryWalletBalanceLagging(proceeds, wallet, sqrtP, tickLower, tickUpper)) {
        return { error: "recovery_wallet_balance_lagging", detail: "wait_for_exit_settlement" };
      }
      const budget = resolveRecoveryWalletMintBudget(proceeds, wallet, sqrtP, tickLower, tickUpper);
      total0 = budget.total0;
      total1 = budget.total1;
    } else {
      total0 = wallet.balance0;
      total1 = wallet.balance1;
    }
  } else {
    let proceeds: ExitProceedsTotals;
    if (args.exitProceeds0 !== undefined && args.exitProceeds1 !== undefined) {
      proceeds = { amount0: args.exitProceeds0, amount1: args.exitProceeds1 };
    } else {
      const m = computeRebalanceMintDesiredAmounts(syncSnapshot);
      proceeds = { amount0: m.amount0Desired, amount1: m.amount1Desired };
    }
    const wallet =
      args.walletBalance0 !== undefined && args.walletBalance1 !== undefined
        ? { balance0: args.walletBalance0, balance1: args.walletBalance1 }
        : undefined;
    const resolved = resolveRebalanceTailTotals(proceeds, wallet);
    total0 = resolved.total0;
    total1 = resolved.total1;
  }

  const tail = await buildTailCallsFromTotals(publicClient, {
    chainId: args.chainId,
    recipient: args.recipient,
    nftTokenId: args.nftTokenId,
    automation: args.automation,
    total0,
    total1,
    forceExactPreMintSwap: args.forceExactPreMintSwap ?? args.tailTotalsSource === "wallet",
  });
  if ("error" in tail) return tail;
  return { calls: tail.calls, endsWithMint: true };
}

/**
 * Full calldata sequence for manual (or PK) rebalance: exit, optional pre-mint swap, NPM approvals, mint — single atomic bundle.
 */
export async function buildRebalanceTxCalls(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
  },
): Promise<{ calls: RebalanceEncodedCall[] } | BuildRebalanceCallsFailure> {
  const automationObj = args.automation && typeof args.automation === "object" ? (args.automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const liquidity = bigintFromUnknown(syncSnapshot.liquidity);
  const calls: RebalanceEncodedCall[] = [];

  if (liquidity > 0n || needsCollectOnly(syncSnapshot)) {
    const exit = await buildExitStageCalls(args);
    if ("error" in exit) return exit;
    if ("skipToTail" in exit && exit.skipToTail) {
      /* tail-only below */
    } else if (exit.ok && "calls" in exit) {
      calls.push(...exit.calls);
    }
  }

  const mintDesired = computeRebalanceMintDesiredAmounts(syncSnapshot);
  const tail = await buildTailCallsFromTotals(publicClient, {
    chainId: args.chainId,
    recipient: args.recipient,
    nftTokenId: args.nftTokenId,
    automation: args.automation,
    total0: mintDesired.amount0Desired,
    total1: mintDesired.amount1Desired,
  });
  if ("error" in tail) return tail;
  calls.push(...tail.calls);

  return { calls };
}
