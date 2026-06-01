import { encodeFunctionData, maxUint128 } from "viem";
import { getUniswapV3Addresses } from "../registry.js";
import { erc20Abi, npmAbi, swapRouter02Abi } from "./abis.js";

export function encodeApproveCalldata(
  token: `0x${string}`,
  spender: `0x${string}`,
  value: bigint,
): { to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, value],
  });
  return { to: token, data, value: 0n };
}

export function encodeMintCalldata(
  chainId: number,
  token0: `0x${string}`,
  token1: `0x${string}`,
  fee: number,
  tickLower: number,
  tickUpper: number,
  amount0Desired: bigint,
  amount1Desired: bigint,
  amount0Min: bigint,
  amount1Min: bigint,
  recipient: `0x${string}`,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const data = encodeFunctionData({
    abi: npmAbi,
    functionName: "mint",
    args: [
      {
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
        deadline,
      },
    ],
  });
  return { chainId, to: nonfungiblePositionManager, data, value: 0n };
}

export function encodeDecreaseLiquidityCalldata(
  chainId: number,
  tokenId: bigint,
  liquidity: bigint,
  amount0Min: bigint,
  amount1Min: bigint,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const data = encodeFunctionData({
    abi: npmAbi,
    functionName: "decreaseLiquidity",
    args: [
      {
        tokenId,
        liquidity,
        amount0Min,
        amount1Min,
        deadline,
      },
    ],
  });
  return { chainId, to: nonfungiblePositionManager, data, value: 0n };
}

export function encodeBurnCalldata(
  chainId: number,
  tokenId: bigint,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const data = encodeFunctionData({
    abi: npmAbi,
    functionName: "burn",
    args: [tokenId],
  });
  return { chainId, to: nonfungiblePositionManager, data, value: 0n };
}

export function encodeExactInputSingleCalldata(
  chainId: number,
  router: `0x${string}`,
  tokenIn: `0x${string}`,
  tokenOut: `0x${string}`,
  fee: number,
  recipient: `0x${string}`,
  amountIn: bigint,
  amountOutMinimum: bigint,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const data = encodeFunctionData({
    abi: swapRouter02Abi,
    functionName: "exactInputSingle",
    args: [
      {
        tokenIn,
        tokenOut,
        fee,
        recipient,
        amountIn,
        amountOutMinimum,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
  return { chainId, to: router, data, value: 0n };
}

/** WC path (§0.1): server builds calldata; client signs and broadcasts. */
export function encodeCollectCalldata(
  chainId: number,
  tokenId: bigint,
  recipient: `0x${string}`,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: bigint } {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const data = encodeFunctionData({
    abi: npmAbi,
    functionName: "collect",
    args: [
      {
        tokenId,
        recipient,
        amount0Max: maxUint128,
        amount1Max: maxUint128,
      },
    ],
  });
  return {
    chainId,
    to: nonfungiblePositionManager,
    data,
    value: 0n,
  };
}

export function encodeIncreaseLiquidityCalldata(
  chainId: number,
  tokenId: bigint,
  amount0Desired: bigint,
  amount1Desired: bigint,
  amount0Min: bigint,
  amount1Min: bigint,
): { chainId: number; to: `0x${string}`; data: `0x${string}`; value: 0n } {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const data = encodeFunctionData({
    abi: npmAbi,
    functionName: "increaseLiquidity",
    args: [
      {
        tokenId,
        amount0Desired,
        amount1Desired,
        amount0Min,
        amount1Min,
        deadline,
      },
    ],
  });
  return { chainId, to: nonfungiblePositionManager, data, value: 0n };
}
