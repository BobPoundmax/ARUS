import type { PublicClient } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import { getAmountsForLiquidity } from "@arus/domain";
import { factoryAbi, npmAbi, poolAbi } from "./abis.js";

export type PositionOnchainSnapshot = {
  token0: `0x${string}`;
  token1: `0x${string}`;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  /** Raw uint128 from `positions()` — often zero while swap fees accrue. */
  tokensOwed0: string;
  tokensOwed1: string;
  /** Simulated `collect` max amounts — matches Uniswap-style “uncollected” display when possible. */
  uncollectedFees0: string;
  uncollectedFees1: string;
  poolAddress: `0x${string}` | null;
  sqrtPriceX96: string | null;
  poolTick: number | null;
  tickSpacing: number | null;
  poolLiquidity: string | null;
  amount0: string;
  amount1: string;
};

const ZERO = "0x0000000000000000000000000000000000000000" as const;

export async function readPositionSnapshot(
  client: PublicClient,
  chainId: number,
  tokenId: bigint,
): Promise<PositionOnchainSnapshot> {
  const { nonfungiblePositionManager, factory } = getUniswapV3Addresses(chainId);
  const pos = await client.readContract({
    address: nonfungiblePositionManager,
    abi: npmAbi,
    functionName: "positions",
    args: [tokenId],
  });
  const token0 = pos[2];
  const token1 = pos[3];
  const fee = Number(pos[4]);
  const tickLower = Number(pos[5]);
  const tickUpper = Number(pos[6]);
  const liquidity = pos[7].toString();
  const tokensOwed0 = pos[10].toString();
  const tokensOwed1 = pos[11].toString();

  const maxU128 = (1n << 128n) - 1n;
  let uncollectedFees0 = tokensOwed0;
  let uncollectedFees1 = tokensOwed1;
  try {
    const owner = await client.readContract({
      address: nonfungiblePositionManager,
      abi: npmAbi,
      functionName: "ownerOf",
      args: [tokenId],
    });
    const { result } = await client.simulateContract({
      address: nonfungiblePositionManager,
      abi: npmAbi,
      functionName: "collect",
      args: [
        {
          tokenId,
          recipient: owner,
          amount0Max: maxU128,
          amount1Max: maxU128,
        },
      ],
      account: owner,
    });
    const [c0, c1] = result as readonly [bigint, bigint];
    uncollectedFees0 = c0.toString();
    uncollectedFees1 = c1.toString();
  } catch {
    // Burned / unauthorized / RPC quirks — fall back to struct tokensOwed.
  }

  let poolAddress: `0x${string}` | null = null;
  let sqrtPriceX96: string | null = null;
  let poolTick: number | null = null;
  let tickSpacing: number | null = null;
  let poolLiquidity: string | null = null;

  const pool = await client.readContract({
    address: factory,
    abi: factoryAbi,
    functionName: "getPool",
    args: [token0, token1, fee],
  });

  if (pool && pool.toLowerCase() !== ZERO.toLowerCase()) {
    poolAddress = pool;
    const slot0 = await client.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "slot0",
    });
    sqrtPriceX96 = slot0[0].toString();
    poolTick = Number(slot0[1]);
    const spacing = await client.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "tickSpacing",
    });
    tickSpacing = Number(spacing);
    const liq = await client.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "liquidity",
    });
    poolLiquidity = liq.toString();
  }

  let amount0 = "0";
  let amount1 = "0";
  if (sqrtPriceX96 !== null) {
    const amounts = getAmountsForLiquidity(
      BigInt(sqrtPriceX96),
      tickLower,
      tickUpper,
      BigInt(liquidity),
    );
    amount0 = amounts.amount0.toString();
    amount1 = amounts.amount1.toString();
  }

  return {
    token0,
    token1,
    fee,
    tickLower,
    tickUpper,
    liquidity,
    tokensOwed0,
    tokensOwed1,
    uncollectedFees0,
    uncollectedFees1,
    poolAddress,
    sqrtPriceX96,
    poolTick,
    tickSpacing,
    poolLiquidity,
    amount0,
    amount1,
  };
}
