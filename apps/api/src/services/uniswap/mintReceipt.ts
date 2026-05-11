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
  let npmLogCount = 0;
  let mintFromZeroHits = 0;
  let firstMintTokenId: bigint | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== npm) continue;
    npmLogCount += 1;
    try {
      const decoded = decodeEventLog({
        abi: erc721TransferAbi,
        eventName: "Transfer",
        data: log.data,
        topics: log.topics,
      });
      if (decoded.args.from?.toLowerCase() === ZERO.toLowerCase() && decoded.args.tokenId !== undefined) {
        mintFromZeroHits += 1;
        if (firstMintTokenId === null) {
          firstMintTokenId = decoded.args.tokenId as bigint;
        }
      }
    } catch {
      continue;
    }
  }
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "c8c8f8" },
    body: JSON.stringify({
      sessionId: "c8c8f8",
      location: "mintReceipt.ts:parseMintedNpmTokenIdFromReceipt",
      message: "mint_receipt_parse_summary",
      data: {
        hypothesisId: "A",
        chainId,
        txHash: receipt.transactionHash,
        npmLogCount,
        mintFromZeroHits,
        resultTokenId: firstMintTokenId?.toString() ?? null,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  return firstMintTokenId;
}
