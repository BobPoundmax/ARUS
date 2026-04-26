type ExistingPositionRef = {
  id: string;
  nftTokenId: string;
  status: string;
};

const BURNED_POSITION_PATTERNS = [
  "invalid token id",
  "invalid tokenid",
  "nonexistent token",
  "owner query for nonexistent token",
  "erc721: invalid token id",
];

export function isBurnedPositionReadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return BURNED_POSITION_PATTERNS.some((pattern) => msg.includes(pattern));
}

export function collectMissingOwnedActivePositionIds(
  existingRows: ExistingPositionRef[],
  ownedTokenIds: ReadonlySet<string>,
): string[] {
  const idsToClose: string[] = [];
  for (const row of existingRows) {
    if (row.status.trim().toLowerCase() === "closed") continue;
    if (!ownedTokenIds.has(row.nftTokenId)) {
      idsToClose.push(row.id);
    }
  }
  return idsToClose;
}
