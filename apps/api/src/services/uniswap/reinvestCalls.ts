import type { PublicClient } from "viem";
import {
  deriveMintAmountsForBalances,
  planRebalancePreMintSwap,
  reinvestPositionTicksFromSync,
  uncollectedFeeAmountsFromSyncSnapshot,
} from "@arus/domain";
import { getUniswapV3Addresses } from "../registry.js";
import { parseAutoRebalanceSettings } from "./autoRebalance.js";
import {
  encodeApproveCalldata,
  encodeCollectCalldata,
  encodeIncreaseLiquidityCalldata,
} from "./calldata.js";
import { planExactPreMintSwap } from "./preMintSwapPlan.js";
import { MINT_SWAP_SLIPPAGE_BPS, prepareExactInSwapForMint } from "./swapPrepare.js";
import type { RebalanceEncodedCall } from "./rebalanceCalls.js";

export type BuildReinvestCallsFailure = { error: string; detail?: string };

const REINVEST_INCREASE_SLIPPAGE_BPS = 50n;

type ReinvestSwapProposal = { tokenInIsToken0: boolean; amountIn: bigint };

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

async function buildIncreaseCallsFromFeeTotals(
  publicClient: PublicClient,
  args: {
    chainId: number;
    nftTokenId: bigint;
    automation: unknown;
    syncSnapshot: Record<string, unknown>;
    total0: bigint;
    total1: bigint;
    recipient: `0x${string}`;
  },
): Promise<{ calls: RebalanceEncodedCall[] } | BuildReinvestCallsFailure> {
  const { syncSnapshot } = args;
  const token0 = syncSnapshot.token0 as `0x${string}`;
  const token1 = syncSnapshot.token1 as `0x${string}`;
  const fee = Number(syncSnapshot.fee ?? 0);
  const tickLower = Number(syncSnapshot.tickLower ?? 0);
  const tickUpper = Number(syncSnapshot.tickUpper ?? 0);
  const poolTick = Number(syncSnapshot.poolTick ?? 0);

  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) {
    return { error: "invalid_reinvest_tick_range" };
  }

  let total0 = args.total0;
  let total1 = args.total1;
  if (total0 <= 0n && total1 <= 0n) {
    return { error: "reinvest_no_fee_amounts" };
  }

  const sqrtP = sqrtPriceX96FromSnapshot(syncSnapshot);
  if (sqrtP === null) {
    return { error: "missing_sqrt_price" };
  }

  const positionTicks = reinvestPositionTicksFromSync({
    tickLower,
    tickUpper,
    poolTick,
  });
  if (!positionTicks || positionTicks.ticksBelow + positionTicks.ticksAbove <= 0) {
    return { error: "invalid_reinvest_position_ticks" };
  }

  const auto = parseAutoRebalanceSettings(args.automation);
  const { nonfungiblePositionManager, swapRouter02, quoterV2 } = getUniswapV3Addresses(args.chainId);

  let swapPlan: ReinvestSwapProposal | null = null;
  if (auto.preMintSwapMode === "exact") {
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
      ticksBelow: positionTicks.ticksBelow,
      ticksAbove: positionTicks.ticksAbove,
    });
    if (heuristic !== null) {
      swapPlan = { tokenInIsToken0: heuristic.tokenInIsToken0, amountIn: heuristic.amountIn };
    }
  }

  let amount0Source = total0;
  let amount1Source = total1;
  const calls: RebalanceEncodedCall[] = [];

  if (swapPlan !== null) {
    const tokenIn = swapPlan.tokenInIsToken0 ? token0 : token1;
    const tokenOut = swapPlan.tokenInIsToken0 ? token1 : token0;
    const postCollectTokenInBalance = swapPlan.tokenInIsToken0 ? total0 : total1;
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
      overrideTokenInBalance: postCollectTokenInBalance,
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

  const mintPlan = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, amount0Source, amount1Source);
  if (mintPlan === null || mintPlan.liquidity <= 0n) {
    return {
      error: swapPlan !== null ? "reinvest_increase_unavailable_after_swap" : "reinvest_increase_unavailable",
      detail: "deriveMintAmountsForBalances returned no increase liquidity for fee totals",
    };
  }

  const amount0Desired = mintPlan.amount0Desired;
  const amount1Desired = mintPlan.amount1Desired;
  const amount0Min = computeAmountMin(amount0Desired, REINVEST_INCREASE_SLIPPAGE_BPS);
  const amount1Min = computeAmountMin(amount1Desired, REINVEST_INCREASE_SLIPPAGE_BPS);

  const ap0 = encodeApproveCalldata(token0, nonfungiblePositionManager, amount0Desired);
  const ap1 = encodeApproveCalldata(token1, nonfungiblePositionManager, amount1Desired);
  calls.push(
    { chainId: args.chainId, to: ap0.to, data: ap0.data, value: ap0.value },
    { chainId: args.chainId, to: ap1.to, data: ap1.data, value: ap1.value },
    encodeIncreaseLiquidityCalldata(
      args.chainId,
      args.nftTokenId,
      amount0Desired,
      amount1Desired,
      amount0Min,
      amount1Min,
    ),
  );

  return { calls };
}

/**
 * Build reinvest pipeline: collect fees to wallet, optional swap, approve + increaseLiquidity.
 * Uses fee amounts from sync snapshot only — never spends unrelated wallet balances.
 */
export async function buildReinvestPipelineCalls(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
  },
): Promise<{ calls: RebalanceEncodedCall[] } | BuildReinvestCallsFailure> {
  const automationObj =
    args.automation && typeof args.automation === "object"
      ? (args.automation as Record<string, unknown>)
      : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) {
    return { error: "missing_sync_snapshot" };
  }

  const { fee0, fee1 } = uncollectedFeeAmountsFromSyncSnapshot(syncSnapshot);
  if (fee0 <= 0n && fee1 <= 0n) {
    return { error: "reinvest_no_uncollected_fees" };
  }

  const calls: RebalanceEncodedCall[] = [
    encodeCollectCalldata(args.chainId, args.nftTokenId, args.recipient),
  ];

  const tail = await buildIncreaseCallsFromFeeTotals(publicClient, {
    chainId: args.chainId,
    nftTokenId: args.nftTokenId,
    automation: args.automation,
    syncSnapshot,
    total0: fee0,
    total1: fee1,
    recipient: args.recipient,
  });
  if ("error" in tail) return tail;
  calls.push(...tail.calls);

  return { calls };
}
