import type { PublicClient } from "viem";
import {
  deriveMintAmountsForBalances,
  planFullWalletRemainderSwapSizing,
} from "@arus/domain";
import { erc20Abi, factoryAbi, poolAbi } from "./abis.js";
import { quoteExactInputSingleAmountOut } from "./swapPrepare.js";

const ZERO_POOL = "0x0000000000000000000000000000000000000000";

export type FullWalletPreMintQuoteResult =
  | { ok: false; error: string; detail?: string }
  | {
      ok: true;
      pool: `0x${string}`;
      token0: `0x${string}`;
      token1: `0x${string}`;
      sqrtPriceX96: string;
      mode: "mintOnly";
      balance0Wei: string;
      balance1Wei: string;
      amount0Desired: string;
      amount1Desired: string;
    }
  | {
      ok: true;
      pool: `0x${string}`;
      token0: `0x${string}`;
      token1: `0x${string}`;
      sqrtPriceX96: string;
      mode: "swap";
      balance0Wei: string;
      balance1Wei: string;
      tokenInIsToken0: boolean;
      swapInWei: string;
      quoterQuotedAmountOut: string;
      amount0Desired: string;
      amount1Desired: string;
    };

export async function quoteFullWalletPreMint(
  publicClient: PublicClient,
  params: {
    chainId: number;
    recipient: `0x${string}`;
    token0: `0x${string}`;
    token1: `0x${string}`;
    factory: `0x${string}`;
    fee: number;
    tickLower: number;
    tickUpper: number;
    quoterV2: `0x${string}`;
  },
): Promise<FullWalletPreMintQuoteResult> {
  const { recipient, token0, token1, factory, fee, tickLower, tickUpper, quoterV2 } = params;

  let pool: `0x${string}`;
  try {
    pool = await publicClient.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getPool",
      args: [token0, token1, fee],
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: "rpc_pool_failed", detail: msg };
  }
  if (!pool || pool.toLowerCase() === ZERO_POOL.toLowerCase()) {
    return { ok: false, error: "pool_not_found" };
  }

  let sqrtPriceX96: bigint;
  try {
    const slot0 = await publicClient.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "slot0",
    });
    sqrtPriceX96 = slot0[0];
    if (sqrtPriceX96 <= 0n) return { ok: false, error: "bad_sqrt_price" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: "rpc_slot0_failed", detail: msg };
  }

  let balance0Wei: bigint;
  let balance1Wei: bigint;
  try {
    [balance0Wei, balance1Wei] = await Promise.all([
      publicClient.readContract({
        address: token0,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      }),
      publicClient.readContract({
        address: token1,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      }),
    ]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: "balance_read_failed", detail: msg };
  }

  const derived1 = deriveMintAmountsForBalances(sqrtPriceX96, tickLower, tickUpper, balance0Wei, balance1Wei);
  if (!derived1 || derived1.liquidity <= 0n) {
    return { ok: false, error: "no_derived_liquidity" };
  }

  const decision = planFullWalletRemainderSwapSizing(balance0Wei, balance1Wei, derived1);
  if (!decision) return { ok: false, error: "remainder_plan_failed" };

  if (decision.kind === "mint_only") {
    return {
      ok: true,
      pool,
      token0,
      token1,
      sqrtPriceX96: sqrtPriceX96.toString(),
      mode: "mintOnly",
      balance0Wei: balance0Wei.toString(),
      balance1Wei: balance1Wei.toString(),
      amount0Desired: derived1.amount0Desired.toString(),
      amount1Desired: derived1.amount1Desired.toString(),
    };
  }

  const tokenIn = decision.tokenInIsToken0 ? token0 : token1;
  const tokenOut = decision.tokenInIsToken0 ? token1 : token0;

  const quote = await quoteExactInputSingleAmountOut(publicClient, {
    quoterV2,
    tokenIn,
    tokenOut,
    amountIn: decision.amountIn,
    fee,
  });
  if (!quote.ok) return quote;

  const post0 = decision.tokenInIsToken0 ? balance0Wei - decision.amountIn : balance0Wei + quote.amountOut;
  const post1 = decision.tokenInIsToken0 ? balance1Wei + quote.amountOut : balance1Wei - decision.amountIn;

  if (post0 < 0n || post1 < 0n) {
    return { ok: false, error: "negative_post_balance_after_quote" };
  }

  const derived2 = deriveMintAmountsForBalances(sqrtPriceX96, tickLower, tickUpper, post0, post1);
  if (!derived2 || derived2.liquidity <= 0n) {
    return { ok: false, error: "post_swap_derive_failed", detail: `${post0} ${post1}` };
  }

  return {
    ok: true,
    pool,
    token0,
    token1,
    sqrtPriceX96: sqrtPriceX96.toString(),
    mode: "swap",
    balance0Wei: balance0Wei.toString(),
    balance1Wei: balance1Wei.toString(),
    tokenInIsToken0: decision.tokenInIsToken0,
    swapInWei: decision.amountIn.toString(),
    quoterQuotedAmountOut: quote.amountOut.toString(),
    amount0Desired: derived2.amount0Desired.toString(),
    amount1Desired: derived2.amount1Desired.toString(),
  };
}
