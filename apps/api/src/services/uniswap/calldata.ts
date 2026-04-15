import { encodeFunctionData, maxUint128 } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import { npmAbi } from "./abis.js";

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
