import type { PublicClient } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import { factoryAbi, npmAbi, poolAbi } from "./abis.js";

export type PositionOnchainSnapshot = {
  token0: `0x${string}`;
  token1: `0x${string}`;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  tokensOwed0: string;
  tokensOwed1: string;
  poolAddress: `0x${string}` | null;
  sqrtPriceX96: string | null;
  poolTick: number | null;
  poolLiquidity: string | null;
  amount0: string;
  amount1: string;
};

const ZERO = "0x0000000000000000000000000000000000000000" as const;

const Q96 = 1n << 96n;
const UINT256_MAX = (1n << 256n) - 1n;

/**
 * BigInt port of Uniswap V3 TickMath.getSqrtRatioAtTick. Returns sqrt(1.0001^tick) * 2^96.
 */
function tickToSqrtPriceX96(tick: number): bigint {
  const absTick = BigInt(Math.abs(tick));
  let ratio =
    (absTick & 0x1n) !== 0n
      ? 0xfffcb933bd6fad37aa2d162d1a594001n
      : 0x100000000000000000000000000000000n;
  if ((absTick & 0x2n) !== 0n) ratio = (ratio * 0xfff97272373d413259a46990580e213an) >> 128n;
  if ((absTick & 0x4n) !== 0n) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdccn) >> 128n;
  if ((absTick & 0x8n) !== 0n) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0n) >> 128n;
  if ((absTick & 0x10n) !== 0n) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644n) >> 128n;
  if ((absTick & 0x20n) !== 0n) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0n) >> 128n;
  if ((absTick & 0x40n) !== 0n) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861n) >> 128n;
  if ((absTick & 0x80n) !== 0n) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053n) >> 128n;
  if ((absTick & 0x100n) !== 0n) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4n) >> 128n;
  if ((absTick & 0x200n) !== 0n) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54n) >> 128n;
  if ((absTick & 0x400n) !== 0n) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3n) >> 128n;
  if ((absTick & 0x800n) !== 0n) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9n) >> 128n;
  if ((absTick & 0x1000n) !== 0n) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825n) >> 128n;
  if ((absTick & 0x2000n) !== 0n) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5n) >> 128n;
  if ((absTick & 0x4000n) !== 0n) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7n) >> 128n;
  if ((absTick & 0x8000n) !== 0n) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6n) >> 128n;
  if ((absTick & 0x10000n) !== 0n) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9n) >> 128n;
  if ((absTick & 0x20000n) !== 0n) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604n) >> 128n;
  if ((absTick & 0x40000n) !== 0n) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98n) >> 128n;
  if ((absTick & 0x80000n) !== 0n) ratio = (ratio * 0x48a170391f7dc42444e8fa2n) >> 128n;

  if (tick > 0) ratio = UINT256_MAX / ratio;

  const shift = ratio >> 32n;
  return ratio % (1n << 32n) === 0n ? shift : shift + 1n;
}

function getAmount0ForLiquidity(sqrtA: bigint, sqrtB: bigint, liquidity: bigint): bigint {
  const [a, b] = sqrtA > sqrtB ? [sqrtB, sqrtA] : [sqrtA, sqrtB];
  if (a === 0n) return 0n;
  return (liquidity * Q96 * (b - a)) / b / a;
}

function getAmount1ForLiquidity(sqrtA: bigint, sqrtB: bigint, liquidity: bigint): bigint {
  const [a, b] = sqrtA > sqrtB ? [sqrtB, sqrtA] : [sqrtA, sqrtB];
  return (liquidity * (b - a)) / Q96;
}

/**
 * Amounts of token0/token1 currently locked in a v3 position, given the pool price and range ticks.
 * Mirrors Uniswap V3 LiquidityAmounts.getAmountsForLiquidity.
 */
export function getAmountsForLiquidity(
  sqrtPriceX96: bigint,
  tickLower: number,
  tickUpper: number,
  liquidity: bigint,
): { amount0: bigint; amount1: bigint } {
  if (liquidity === 0n) return { amount0: 0n, amount1: 0n };
  const sqrtLowerRaw = tickToSqrtPriceX96(tickLower);
  const sqrtUpperRaw = tickToSqrtPriceX96(tickUpper);
  const [sqrtLower, sqrtUpper] =
    sqrtLowerRaw > sqrtUpperRaw ? [sqrtUpperRaw, sqrtLowerRaw] : [sqrtLowerRaw, sqrtUpperRaw];
  if (sqrtPriceX96 <= sqrtLower) {
    return { amount0: getAmount0ForLiquidity(sqrtLower, sqrtUpper, liquidity), amount1: 0n };
  }
  if (sqrtPriceX96 < sqrtUpper) {
    return {
      amount0: getAmount0ForLiquidity(sqrtPriceX96, sqrtUpper, liquidity),
      amount1: getAmount1ForLiquidity(sqrtLower, sqrtPriceX96, liquidity),
    };
  }
  return { amount0: 0n, amount1: getAmount1ForLiquidity(sqrtLower, sqrtUpper, liquidity) };
}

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

  let poolAddress: `0x${string}` | null = null;
  let sqrtPriceX96: string | null = null;
  let poolTick: number | null = null;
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
    poolAddress,
    sqrtPriceX96,
    poolTick,
    poolLiquidity,
    amount0,
    amount1,
  };
}
