import { decodeEventLog, parseAbi } from "viem";
import type { TransactionReceipt } from "viem";
import { getUniswapV3Addresses } from "@arus/contracts";

const erc721TransferAbi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

const ZERO = "0x0000000000000000000000000000000000000000" as const;

/**
 * Best-effort: new NPM mints emit ERC721 Transfer from zero address.
 */
export function parseMintedNpmTokenIdFromReceipt(
  chainId: number,
  receipt: TransactionReceipt,
): bigint | null {
  const { nonfungiblePositionManager } = getUniswapV3Addresses(chainId);
  const npm = nonfungiblePositionManager.toLowerCase();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== npm) continue;
    try {
      const decoded = decodeEventLog({
        abi: erc721TransferAbi,
        eventName: "Transfer",
        data: log.data,
        topics: log.topics,
      });
      if (decoded.args.from?.toLowerCase() === ZERO.toLowerCase() && decoded.args.tokenId !== undefined) {
        return decoded.args.tokenId as bigint;
      }
    } catch {
      continue;
    }
  }
  return null;
}
