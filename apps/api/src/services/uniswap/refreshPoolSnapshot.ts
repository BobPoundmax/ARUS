import type { PublicClient } from "viem";
import { poolAbi } from "./abis.js";

/** Refresh pool price fields on syncSnapshot when the position NFT is no longer readable. */
export async function refreshPoolPriceInSyncSnapshot(
  client: PublicClient,
  syncSnapshot: Record<string, unknown>,
  poolAddress: `0x${string}`,
): Promise<Record<string, unknown>> {
  const slot0 = await client.readContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "slot0",
  });
  const spacing = await client.readContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "tickSpacing",
  });
  const liq = await client.readContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "liquidity",
  });
  return {
    ...syncSnapshot,
    syncedAt: new Date().toISOString(),
    sqrtPriceX96: slot0[0].toString(),
    poolTick: Number(slot0[1]),
    tickSpacing: Number(spacing),
    poolLiquidity: liq.toString(),
    liquidity: "0",
    amount0: "0",
    amount1: "0",
    tokensOwed0: "0",
    tokensOwed1: "0",
    uncollectedFees0: "0",
    uncollectedFees1: "0",
  };
}
