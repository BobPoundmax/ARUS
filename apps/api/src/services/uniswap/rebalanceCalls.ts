import type { PublicClient } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import {
  deriveMintAmountsForBalances,
  MAX_TICK,
  MIN_TICK,
  planRebalancePreMintSwap,
  requiredAmount0ForAmount1,
  requiredAmount1ForAmount0,
} from "@arus/domain";
import {
  computeAutoRebalanceTickRange,
  computeRebalanceMintDesiredAmounts,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
} from "./autoRebalance.js";
import {
  encodeApproveCalldata,
  encodeBurnCalldata,
  encodeCollectCalldata,
  encodeDecreaseLiquidityCalldata,
  encodeMintCalldata,
} from "./calldata.js";
import {
  MINT_SWAP_SLIPPAGE_BPS,
  prepareExactInSwapForMint,
  quoteExactInputSingleAmountOut,
} from "./swapPrepare.js";

export type RebalanceEncodedCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
};

export type BuildRebalanceCallsFailure = { error: string; detail?: string };
type RebalanceSwapProposal = { tokenInIsToken0: boolean; amountIn: bigint };

const REBALANCE_MINT_SLIPPAGE_BPS = 50n;
const REBALANCE_RATIO_DUST = 3n;
const EXACT_SWAP_SEARCH_STEPS = 16;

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

function detectSurplusTokenIn(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
  amount1: bigint,
): boolean | null {
  const need1 = requiredAmount1ForAmount0(sqrtP, tickLower, tickUpper, amount0);
  if (need1 !== null && amount1 > need1 + REBALANCE_RATIO_DUST) return false;
  const need0 = requiredAmount0ForAmount1(sqrtP, tickLower, tickUpper, amount1);
  if (need0 !== null && amount0 > need0 + REBALANCE_RATIO_DUST) return true;
  return null;
}

function imbalanceGap(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
  amount1: bigint,
): bigint {
  const need1 = requiredAmount1ForAmount0(sqrtP, tickLower, tickUpper, amount0);
  if (need1 !== null && amount1 > need1) return amount1 - need1;
  const need0 = requiredAmount0ForAmount1(sqrtP, tickLower, tickUpper, amount1);
  if (need0 !== null && amount0 > need0) return amount0 - need0;
  return 0n;
}

async function planExactPreMintSwap(
  publicClient: PublicClient,
  args: {
    token0: `0x${string}`;
    token1: `0x${string}`;
    quoterV2: `0x${string}`;
    fee: number;
    total0: bigint;
    total1: bigint;
    sqrtP: bigint;
    tickLower: number;
    tickUpper: number;
  },
): Promise<RebalanceSwapProposal | null> {
  const side = detectSurplusTokenIn(args.sqrtP, args.tickLower, args.tickUpper, args.total0, args.total1);
  if (side === null) return null;
  const tokenInIsToken0 = side;
  const tokenIn = tokenInIsToken0 ? args.token0 : args.token1;
  const tokenOut = tokenInIsToken0 ? args.token1 : args.token0;
  const maxAmountIn = tokenInIsToken0 ? args.total0 : args.total1;
  if (maxAmountIn <= 1n) return null;

  const quoteCache = new Map<string, bigint>();
  const quoteOut = async (amountIn: bigint): Promise<bigint | null> => {
    if (amountIn <= 0n) return 0n;
    const k = amountIn.toString();
    const cached = quoteCache.get(k);
    if (cached !== undefined) return cached;
    const q = await quoteExactInputSingleAmountOut(publicClient, {
      quoterV2: args.quoterV2,
      tokenIn,
      tokenOut,
      amountIn,
      fee: args.fee,
    });
    if (!q.ok) return null;
    quoteCache.set(k, q.amountOut);
    return q.amountOut;
  };

  let lo = 1n;
  let hi = maxAmountIn - 1n;
  for (let i = 0; i < EXACT_SWAP_SEARCH_STEPS && lo < hi; i += 1) {
    const mid = (lo + hi) / 2n;
    const quoted = await quoteOut(mid);
    if (quoted === null || quoted <= 0n) break;
    const post0 = tokenInIsToken0 ? args.total0 - mid : args.total0 + quoted;
    const post1 = tokenInIsToken0 ? args.total1 + quoted : args.total1 - mid;
    const stillSameSurplus = detectSurplusTokenIn(args.sqrtP, args.tickLower, args.tickUpper, post0, post1);
    if (stillSameSurplus === tokenInIsToken0) {
      lo = mid + 1n;
    } else {
      hi = mid;
    }
  }

  const candidates = [lo, hi, lo > 1n ? lo - 1n : 1n, hi < maxAmountIn - 1n ? hi + 1n : hi];
  let best: { amountIn: bigint; gap: bigint } | null = null;
  for (const amountIn of candidates) {
    if (amountIn <= 0n || amountIn >= maxAmountIn) continue;
    const quoted = await quoteOut(amountIn);
    if (quoted === null || quoted <= 0n) continue;
    const post0 = tokenInIsToken0 ? args.total0 - amountIn : args.total0 + quoted;
    const post1 = tokenInIsToken0 ? args.total1 + quoted : args.total1 - amountIn;
    const gap = imbalanceGap(args.sqrtP, args.tickLower, args.tickUpper, post0, post1);
    if (best === null || gap < best.gap) {
      best = { amountIn, gap };
    }
  }
  if (best === null) return null;
  return { tokenInIsToken0, amountIn: best.amountIn };
}

/**
 * Full calldata sequence for manual (or PK) rebalance: exit, optional pre-mint swap, NPM approvals, mint.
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
  const { chainId, recipient, nftTokenId, automation } = args;

  const automationObj = automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const liquidity = BigInt(String(syncSnapshot.liquidity ?? "0"));
  const token0 = syncSnapshot.token0 as `0x${string}`;
  const token1 = syncSnapshot.token1 as `0x${string}`;
  const fee = Number(syncSnapshot.fee ?? 0);

  const auto = parseAutoRebalanceSettings(automation);
  const syncLike = parseSyncSnapshot(automation);
  const computedRange = computeAutoRebalanceTickRange(syncLike, auto);
  const fallbackTickLower = Number(syncSnapshot.tickLower ?? 0);
  const fallbackTickUpper = Number(syncSnapshot.tickUpper ?? 0);
  const tickLower = computedRange?.tickLower ?? fallbackTickLower;
  const tickUpper = computedRange?.tickUpper ?? fallbackTickUpper;

  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) {
    return { error: "invalid_rebalance_tick_range" };
  }
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) {
    return { error: "rebalance_tick_range_out_of_bounds" };
  }

  const { amount0Desired: total0, amount1Desired: total1 } = computeRebalanceMintDesiredAmounts(syncSnapshot);
  if (total0 <= 0n && total1 <= 0n) {
    return { error: "rebalance_no_amounts" };
  }

  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);
  const tickShareDenom = auto.ticksBelowPrice + auto.ticksAbovePrice;
  if (tickShareDenom > 0 && sqrtP === null && (total0 > 0n || total1 > 0n)) {
    return { error: "missing_sqrt_price" };
  }

  const { nonfungiblePositionManager, swapRouter02, quoterV2 } = getUniswapV3Addresses(chainId);
  let swapPlan: RebalanceSwapProposal | null = null;
  if (sqrtP !== null) {
    if (auto.preMintSwapMode === "exact") {
      swapPlan = await planExactPreMintSwap(publicClient, {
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

  let amount0Desired = total0;
  let amount1Desired = total1;
  let amount0Min = computeAmountMin(amount0Desired, REBALANCE_MINT_SLIPPAGE_BPS);
  let amount1Min = computeAmountMin(amount1Desired, REBALANCE_MINT_SLIPPAGE_BPS);

  const calls: RebalanceEncodedCall[] = [
    encodeDecreaseLiquidityCalldata(chainId, nftTokenId, liquidity, 0n, 0n),
    encodeCollectCalldata(chainId, nftTokenId, recipient),
    encodeBurnCalldata(chainId, nftTokenId),
  ];

  if (swapPlan !== null) {
    const tokenIn = swapPlan.tokenInIsToken0 ? token0 : token1;
    const tokenOut = swapPlan.tokenInIsToken0 ? token1 : token0;
    const postExitTokenInBalance = swapPlan.tokenInIsToken0 ? total0 : total1;
    const swapRes = await prepareExactInSwapForMint(publicClient, {
      chainId,
      fee,
      token0,
      token1,
      tokenIn,
      tokenOut,
      amountInRequested: swapPlan.amountIn,
      amount0Desired: 0n,
      amount1Desired: 0n,
      recipient,
      swapRouter02,
      quoterV2,
      slippageBps: MINT_SWAP_SLIPPAGE_BPS,
      overrideTokenInBalance: postExitTokenInBalance,
      reserveTokenInForMint: 0n,
    });
    if (!swapRes.ok) {
      return { error: swapRes.error, detail: swapRes.detail };
    }
    if (sqrtP === null) return { error: "missing_sqrt_price" };

    const conservative0 = swapPlan.tokenInIsToken0
      ? total0 - swapPlan.amountIn
      : total0 + swapRes.amountOutMin;
    const conservative1 = swapPlan.tokenInIsToken0
      ? total1 + swapRes.amountOutMin
      : total1 - swapPlan.amountIn;
    const mintPlan = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, conservative0, conservative1);
    if (mintPlan === null || mintPlan.liquidity <= 0n) {
      return { error: "rebalance_mint_unavailable_after_swap" };
    }
    amount0Desired = mintPlan.amount0Desired;
    amount1Desired = mintPlan.amount1Desired;
    amount0Min = computeAmountMin(amount0Desired, REBALANCE_MINT_SLIPPAGE_BPS);
    amount1Min = computeAmountMin(amount1Desired, REBALANCE_MINT_SLIPPAGE_BPS);
    calls.push(...swapRes.calls);
  }

  const ap0 = encodeApproveCalldata(token0, nonfungiblePositionManager, amount0Desired);
  const ap1 = encodeApproveCalldata(token1, nonfungiblePositionManager, amount1Desired);
  calls.push(
    { chainId, to: ap0.to, data: ap0.data, value: ap0.value },
    { chainId, to: ap1.to, data: ap1.data, value: ap1.value },
    encodeMintCalldata(
      chainId,
      token0,
      token1,
      fee,
      tickLower,
      tickUpper,
      amount0Desired,
      amount1Desired,
      amount0Min,
      amount1Min,
      recipient,
    ),
  );

  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "e76683" },
    body: JSON.stringify({
      sessionId: "e76683",
      runId: "pre-fix",
      hypothesisId: "H1_H3_H5",
      location: "rebalanceCalls.ts:buildRebalanceTxCalls",
      message: "rebalance mint plan",
      data: {
        chainId,
        liquidity: liquidity.toString(),
        total0: total0.toString(),
        total1: total1.toString(),
        swapPlan:
          swapPlan === null
            ? null
            : {
                tokenInIsToken0: swapPlan.tokenInIsToken0,
                amountIn: swapPlan.amountIn.toString(),
              },
        preMintSwapMode: auto.preMintSwapMode,
        finalAmount0Desired: amount0Desired.toString(),
        finalAmount1Desired: amount1Desired.toString(),
        finalAmount0Min: amount0Min.toString(),
        finalAmount1Min: amount1Min.toString(),
        tickLower,
        tickUpper,
        fee,
        sqrtP: sqrtP?.toString() ?? null,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

  return { calls };
}
