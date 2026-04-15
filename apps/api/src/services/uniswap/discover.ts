import type { PublicClient } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";
import { npmAbi } from "./abis.js";

/** Enumerate Uniswap v3 position NFT tokenIds owned by `owner` on `chainId`. */
export async function discoverNpmTokenIds(
  client: PublicClient,
  chainId: number,
  owner: `0x${string}`,
): Promise<bigint[]> {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const bal = await client.readContract({
    address: nonfungiblePositionManager,
    abi: npmAbi,
    functionName: "balanceOf",
    args: [owner],
  });
  const n = Number(bal);
  if (!Number.isSafeInteger(n) || n > 10_000) {
    throw new Error("npm_balance_unreasonable");
  }
  const out: bigint[] = [];
  for (let i = 0; i < n; i += 1) {
    const id = await client.readContract({
      address: nonfungiblePositionManager,
      abi: npmAbi,
      functionName: "tokenOfOwnerByIndex",
      args: [owner, BigInt(i)],
    });
    out.push(id);
  }
  return out;
}
