import { encodeFunctionData, maxUint128 } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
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
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "b8b977" },
    body: JSON.stringify({
      sessionId: "b8b977",
      hypothesisId: "H2",
      location: "apps/api/src/services/uniswap/calldata.ts:encodeExactInputSingleCalldata",
      message: "swap_calldata_built",
      data: {
        chainId,
        router,
        selector: data.slice(0, 10),
        tokenIn,
        tokenOut,
        fee,
        recipient,
        amountIn: amountIn.toString(),
        amountOutMinimum: amountOutMinimum.toString(),
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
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
