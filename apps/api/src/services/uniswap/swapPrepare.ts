import type { PublicClient } from "viem";
import { isAddress } from "viem";
import { encodeApproveCalldata, encodeExactInputSingleCalldata } from "./calldata.js";
import { erc20Abi, quoterV2Abi } from "./abis.js";

export const MINT_SWAP_SLIPPAGE_BPS = 50;

export type PreparedSwapCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
};

export type PrepareExactInSwapForMintResult =
  | {
      ok: true;
      calls: PreparedSwapCall[];
      amountIn: bigint;
      amountOutMin: bigint;
      quoterQuotedAmountOut: string;
    }
  | { ok: false; error: string; detail?: string };

export async function quoteExactInputSingleAmountOut(
  publicClient: PublicClient,
  params: {
    quoterV2: `0x${string}`;
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: bigint;
    fee: number;
  },
): Promise<{ ok: true; amountOut: bigint } | { ok: false; error: string; detail?: string }> {
  try {
    const quoteResult = await publicClient.readContract({
      address: params.quoterV2,
      abi: quoterV2Abi,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: params.tokenIn,
          tokenOut: params.tokenOut,
          amountIn: params.amountIn,
          fee: params.fee,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    return { ok: true, amountOut: quoteResult[0] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: "swap_quote_failed", detail: msg };
  }
}

/**
 * Quote and encode approve + exactInputSingle for a pre-mint swap (exact-in), reusing the same
 * spendable balance rule as /positions/mint/prepare.
 */
export async function prepareExactInSwapForMint(
  publicClient: PublicClient,
  params: {
    chainId: number;
    fee: number;
    token0: `0x${string}`;
    token1: `0x${string}`;
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountInRequested: bigint;
    amount0Desired: bigint;
    amount1Desired: bigint;
    recipient: `0x${string}`;
    swapRouter02: `0x${string}`;
    quoterV2: `0x${string}`;
    slippageBps: number;
    /**
     * When set, skip `balanceOf` and use this value (e.g. rebalance: tokenIn balance after exit, from sync snapshot).
     */
    overrideTokenInBalance?: bigint;
    /**
     * Optional explicit reserve for the tokenIn mint leg; when omitted, derived from amount0Desired/amount1Desired.
     */
    reserveTokenInForMint?: bigint;
  },
): Promise<PrepareExactInSwapForMintResult> {
  const {
    chainId,
    fee,
    token0,
    token1,
    tokenIn,
    tokenOut,
    amountInRequested,
    amount0Desired,
    amount1Desired,
    recipient,
    swapRouter02,
    quoterV2,
    slippageBps,
    overrideTokenInBalance,
    reserveTokenInForMint,
  } = params;

  if (!isAddress(tokenIn) || !isAddress(tokenOut)) {
    return { ok: false, error: "bad_swap_addresses" };
  }
  const tokenInAddr = tokenIn as `0x${string}`;
  const tokenOutAddr = tokenOut as `0x${string}`;
  const isValidPairDirection =
    (tokenInAddr.toLowerCase() === token0.toLowerCase() && tokenOutAddr.toLowerCase() === token1.toLowerCase()) ||
    (tokenInAddr.toLowerCase() === token1.toLowerCase() && tokenOutAddr.toLowerCase() === token0.toLowerCase());
  if (!isValidPairDirection) {
    return { ok: false, error: "bad_swap_pair" };
  }

  let balanceIn: bigint;
  if (overrideTokenInBalance !== undefined) {
    balanceIn = overrideTokenInBalance;
  } else {
    try {
      balanceIn = await publicClient.readContract({
        address: tokenInAddr,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: "swap_balance_read_failed", detail: msg };
    }
  }

  const tokenInIsToken0 = tokenInAddr.toLowerCase() === token0.toLowerCase();
  const mintLegTokenIn =
    reserveTokenInForMint !== undefined ? reserveTokenInForMint : tokenInIsToken0 ? amount0Desired : amount1Desired;
  const spendableIn = balanceIn > mintLegTokenIn ? balanceIn - mintLegTokenIn : 0n;

  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "b8b977" },
    body: JSON.stringify({
      sessionId: "b8b977",
      hypothesisId: "H3",
      location: "apps/api/src/services/uniswap/swapPrepare.ts:prepareExactInSwapForMint",
      message: "spendable_check",
      data: {
        recipient,
        tokenIn: tokenInAddr,
        tokenOut: tokenOutAddr,
        balanceIn: balanceIn.toString(),
        mintLegTokenIn: mintLegTokenIn.toString(),
        spendableIn: spendableIn.toString(),
        amountInRequested: amountInRequested.toString(),
        amount0Desired: amount0Desired.toString(),
        amount1Desired: amount1Desired.toString(),
        usedOverrideBalance: overrideTokenInBalance !== undefined,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

  if (amountInRequested > spendableIn) {
    return {
      ok: false,
      error: "swap_insufficient_spendable",
      detail:
        "Not enough tokenIn balance after reserving the mint amounts. Reduce a mint amount, add tokenIn, or top up the other token.",
    };
  }

  const quote = await quoteExactInputSingleAmountOut(publicClient, {
    quoterV2,
    tokenIn: tokenInAddr,
    tokenOut: tokenOutAddr,
    amountIn: amountInRequested,
    fee,
  });
  if (!quote.ok) return quote;
  const amountOutQuoted = quote.amountOut;

  if (amountOutQuoted <= 0n) {
    return { ok: false, error: "swap_quote_zero" };
  }

  const amountOutMin = (amountOutQuoted * BigInt(10_000 - slippageBps)) / 10_000n;
  if (amountOutMin <= 0n) {
    return { ok: false, error: "bad_swap_min_out" };
  }

  const approveIn = encodeApproveCalldata(tokenInAddr, swapRouter02, amountInRequested);
  const swapCall = encodeExactInputSingleCalldata(
    chainId,
    swapRouter02,
    tokenInAddr,
    tokenOutAddr,
    fee,
    recipient,
    amountInRequested,
    amountOutMin,
  );

  return {
    ok: true,
    calls: [
      { chainId, to: approveIn.to, data: approveIn.data, value: approveIn.value },
      { chainId, to: swapCall.to, data: swapCall.data, value: swapCall.value },
    ],
    amountIn: amountInRequested,
    amountOutMin,
    quoterQuotedAmountOut: amountOutQuoted.toString(),
  };
}
