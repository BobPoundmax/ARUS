import { getUniswapV3Addresses } from "@arus/contracts";
import type { Hex, PublicClient } from "viem";
import { getAddress, parseEventLogs } from "viem";

const erc721TransferAbi = [
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
    ],
  },
] as const;

const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * If the receipt contains exactly one NPM mint (ERC-721 Transfer from zero) to `executorAddress`, returns that token id.
 */
export async function extractMintedNpmTokenId(
  client: PublicClient,
  chainId: number,
  txHash: Hex,
  executorAddress: `0x${string}`,
): Promise<bigint | null> {
  const receipt = await client.getTransactionReceipt({ hash: txHash });
  if (!receipt) return null;
  const npm = getUniswapV3Addresses(chainId).nonfungiblePositionManager;
  const npmLc = npm.toLowerCase();
  const toLc = getAddress(executorAddress).toLowerCase();
  const zeroLc = ZERO.toLowerCase();

  const minted: bigint[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== npmLc) continue;
    let decoded;
    try {
      decoded = parseEventLogs({
        abi: erc721TransferAbi,
        logs: [log],
      });
    } catch {
      continue;
    }
    for (const ev of decoded) {
      if (ev.eventName !== "Transfer") continue;
      const { from, to, tokenId } = ev.args as {
        from: `0x${string}`;
        to: `0x${string}`;
        tokenId: bigint;
      };
      if (from.toLowerCase() !== zeroLc) continue;
      if (to.toLowerCase() !== toLc) continue;
      minted.push(tokenId);
    }
  }
  if (minted.length !== 1) return null;
  return minted[0]!;
}
