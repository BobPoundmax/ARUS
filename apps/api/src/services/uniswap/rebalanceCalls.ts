import type { PublicClient } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import { MAX_TICK, MIN_TICK, planRebalancePreMintSwap } from "@arus/domain";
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
import { MINT_SWAP_SLIPPAGE_BPS, prepareExactInSwapForMint } from "./swapPrepare.js";

export type RebalanceEncodedCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
};

export type BuildRebalanceCallsFailure = { error: string; detail?: string };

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

  const swapPlan = planRebalancePreMintSwap({
    total0,
    total1,
    tickLower,
    tickUpper,
    sqrtPriceX96: sqrtP ?? 0n,
    ticksBelow: auto.ticksBelowPrice,
    ticksAbove: auto.ticksAbovePrice,
  });

  let amount0Desired = total0;
  let amount1Desired = total1;

  if (swapPlan !== null) {
    amount0Desired = swapPlan.amount0Desired;
    amount1Desired = swapPlan.amount1Desired;
  }

  const { nonfungiblePositionManager, swapRouter02, quoterV2 } = getUniswapV3Addresses(chainId);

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
      amount0Desired,
      amount1Desired,
      recipient,
      swapRouter02,
      quoterV2,
      slippageBps: MINT_SWAP_SLIPPAGE_BPS,
      overrideTokenInBalance: postExitTokenInBalance,
    });
    if (!swapRes.ok) {
      return { error: swapRes.error, detail: swapRes.detail };
    }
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
      0n,
      0n,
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
                amount0Desired: swapPlan.amount0Desired.toString(),
                amount1Desired: swapPlan.amount1Desired.toString(),
              },
        finalAmount0Desired: amount0Desired.toString(),
        finalAmount1Desired: amount1Desired.toString(),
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
