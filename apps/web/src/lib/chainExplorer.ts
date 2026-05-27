const TX_EXPLORER_BY_CHAIN: Record<number, string> = {
  1: "https://etherscan.io/tx/",
  10: "https://optimistic.etherscan.io/tx/",
  56: "https://bscscan.com/tx/",
  100: "https://gnosisscan.io/tx/",
  137: "https://polygonscan.com/tx/",
  8453: "https://basescan.org/tx/",
  42161: "https://arbiscan.io/tx/",
  130: "https://uniscan.xyz/tx/",
  143: "https://monadvision.com/tx/",
  196: "https://www.oklink.com/xlayer/tx/",
};

export function txExplorerUrl(chainId: number, txHash: string): string | null {
  const base = TX_EXPLORER_BY_CHAIN[chainId];
  if (!base || !txHash.startsWith("0x")) return null;
  return `${base}${txHash}`;
}
