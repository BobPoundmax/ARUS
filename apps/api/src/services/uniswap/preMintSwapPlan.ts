import type { PublicClient } from "viem";
import {
  deriveMintAmountsForBalances,
  MAX_TICK,
  MIN_TICK,
  planRebalancePreMintSwap,
  REBALANCE_RATIO_DUST_WEI,
  requiredAmount0ForAmount1,
  requiredAmount1ForAmount0,
} from "@arus/domain";
import { quoteExactInputSingleAmountOut } from "./swapPrepare.js";

export type PreMintSwapProposal = {
  tokenInIsToken0: boolean;
  amountIn: bigint;
  /** Quoted output at amountIn (exact mode); heuristic uses v3 math approximation when absent. */
  quotedAmountOut: bigint;
};

export type MintPreview = {
  amount0Desired: bigint;
  amount1Desired: bigint;
  liquidity: bigint;
};

export type PlanPreMintSwapForBalancesParams = {
  mode: "heuristic" | "exact";
  token0: `0x${string}`;
  token1: `0x${string}`;
  quoterV2: `0x${string}`;
  fee: number;
  total0: bigint;
  total1: bigint;
  sqrtP: bigint;
  tickLower: number;
  tickUpper: number;
  ticksBelow?: number;
  ticksAbove?: number;
};

export type PlanPreMintSwapForBalancesResult =
  | {
      ok: true;
      swap: PreMintSwapProposal | null;
      mintPreview: MintPreview;
      postSwapBalances: { balance0: bigint; balance1: bigint };
    }
  | { ok: false; error: string; detail?: string };

const EXACT_SWAP_SEARCH_STEPS = 16;

export function detectSurplusTokenIn(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  amount0: bigint,
  amount1: bigint,
): boolean | null {
  const need1 = requiredAmount1ForAmount0(sqrtP, tickLower, tickUpper, amount0);
  if (need1 !== null && amount1 > need1 + REBALANCE_RATIO_DUST_WEI) return false;
  const need0 = requiredAmount0ForAmount1(sqrtP, tickLower, tickUpper, amount1);
  if (need0 !== null && amount0 > need0 + REBALANCE_RATIO_DUST_WEI) return true;
  return null;
}

export function imbalanceGap(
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

export function buildPostSwapMintPreview(
  sqrtP: bigint,
  tickLower: number,
  tickUpper: number,
  balance0: bigint,
  balance1: bigint,
): MintPreview | null {
  const derived = deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, balance0, balance1);
  if (derived === null || derived.liquidity <= 0n) return null;
  return {
    amount0Desired: derived.amount0Desired,
    amount1Desired: derived.amount1Desired,
    liquidity: derived.liquidity,
  };
}

function postBalancesFromSwap(
  total0: bigint,
  total1: bigint,
  tokenInIsToken0: boolean,
  amountIn: bigint,
  quotedOut: bigint,
): { balance0: bigint; balance1: bigint } {
  if (tokenInIsToken0) {
    return { balance0: total0 - amountIn, balance1: total1 + quotedOut };
  }
  return { balance0: total0 + quotedOut, balance1: total1 - amountIn };
}

export async function planExactPreMintSwap(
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
): Promise<PreMintSwapProposal | null> {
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
  let best: { amountIn: bigint; gap: bigint; quotedOut: bigint } | null = null;
  for (const amountIn of candidates) {
    if (amountIn <= 0n || amountIn >= maxAmountIn) continue;
    const quoted = await quoteOut(amountIn);
    if (quoted === null || quoted <= 0n) continue;
    const post0 = tokenInIsToken0 ? args.total0 - amountIn : args.total0 + quoted;
    const post1 = tokenInIsToken0 ? args.total1 + quoted : args.total1 - amountIn;
    const gap = imbalanceGap(args.sqrtP, args.tickLower, args.tickUpper, post0, post1);
    if (best === null || gap < best.gap) {
      best = { amountIn, gap, quotedOut: quoted };
    }
  }
  if (best === null) return null;
  return { tokenInIsToken0, amountIn: best.amountIn, quotedAmountOut: best.quotedOut };
}

export async function planPreMintSwapForBalances(
  publicClient: PublicClient,
  params: PlanPreMintSwapForBalancesParams,
): Promise<PlanPreMintSwapForBalancesResult> {
  const { sqrtP, tickLower, tickUpper, total0, total1 } = params;

  if (sqrtP <= 0n) {
    return { ok: false, error: "missing_sqrt_price" };
  }
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) {
    return { ok: false, error: "invalid_tick_range" };
  }
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) {
    return { ok: false, error: "tick_range_out_of_bounds" };
  }
  if (total0 <= 0n && total1 <= 0n) {
    return { ok: false, error: "zero_balances" };
  }

  let swap: PreMintSwapProposal | null = null;

  if (params.mode === "exact") {
    swap = await planExactPreMintSwap(publicClient, {
      token0: params.token0,
      token1: params.token1,
      quoterV2: params.quoterV2,
      fee: params.fee,
      total0,
      total1,
      sqrtP,
      tickLower,
      tickUpper,
    });
  } else {
    const ticksBelow = params.ticksBelow ?? 0;
    const ticksAbove = params.ticksAbove ?? 0;
    const heuristic = planRebalancePreMintSwap({
      total0,
      total1,
      tickLower,
      tickUpper,
      sqrtPriceX96: sqrtP,
      ticksBelow,
      ticksAbove,
    });
    if (heuristic !== null) {
      const tokenIn = heuristic.tokenInIsToken0 ? params.token0 : params.token1;
      const tokenOut = heuristic.tokenInIsToken0 ? params.token1 : params.token0;
      const quote = await quoteExactInputSingleAmountOut(publicClient, {
        quoterV2: params.quoterV2,
        tokenIn,
        tokenOut,
        amountIn: heuristic.amountIn,
        fee: params.fee,
      });
      if (!quote.ok) {
        return { ok: false, error: quote.error, detail: quote.detail };
      }
      swap = {
        tokenInIsToken0: heuristic.tokenInIsToken0,
        amountIn: heuristic.amountIn,
        quotedAmountOut: quote.amountOut,
      };
    }
  }

  const postSwapBalances =
    swap === null
      ? { balance0: total0, balance1: total1 }
      : postBalancesFromSwap(total0, total1, swap.tokenInIsToken0, swap.amountIn, swap.quotedAmountOut);

  const mintPreview = buildPostSwapMintPreview(sqrtP, tickLower, tickUpper, postSwapBalances.balance0, postSwapBalances.balance1);
  if (mintPreview === null) {
    return {
      ok: false,
      error: "no_liquidity_for_range",
      detail: "deriveMintAmountsForBalances returned no mintable liquidity",
    };
  }

  return { ok: true, swap, mintPreview, postSwapBalances };
}
