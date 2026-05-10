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
export type RebalancePipelineStage = "exit" | "tail";

type RebalanceSwapProposal = { tokenInIsToken0: boolean; amountIn: bigint };

const REBALANCE_MINT_SLIPPAGE_BPS = 50n;
const REBALANCE_RATIO_DUST = 3n;
const EXACT_SWAP_SEARCH_STEPS = 16;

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

export type TailTotalsSource = "snapshot" | "wallet";

async function buildTailCallsFromTotals(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
    total0: bigint;
    total1: bigint;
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

  const auto = parseAutoRebalanceSettings(args.automation);
  const syncLike = parseSyncSnapshot(args.automation);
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
 * For `tail`, pass wallet balances after exit; worker reads ERC20 balances when stage is tail.
 */
export async function buildRebalancePipelineCalls(
  publicClient: PublicClient,
  args: {
    chainId: number;
    recipient: `0x${string}`;
    nftTokenId: bigint;
    automation: unknown;
    stage: RebalancePipelineStage;
    /** Required for tail — usually wallet balances after exit */
    walletBalance0?: bigint;
    walletBalance1?: bigint;
    /** When tail uses snapshot totals (atomic manual bundle) */
    tailTotalsSource?: TailTotalsSource;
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

  let total0: bigint;
  let total1: bigint;
  if (args.tailTotalsSource === "snapshot") {
    const m = computeRebalanceMintDesiredAmounts(syncSnapshot);
    total0 = m.amount0Desired;
    total1 = m.amount1Desired;
  } else {
    total0 = args.walletBalance0 ?? 0n;
    total1 = args.walletBalance1 ?? 0n;
  }

  const tail = await buildTailCallsFromTotals(publicClient, {
    chainId: args.chainId,
    recipient: args.recipient,
    nftTokenId: args.nftTokenId,
    automation: args.automation,
    total0,
    total1,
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
