export type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: string | null;
  usdCreditBalance: string;
  automatedPositionCount: number;
  wallet: {
    mode: string;
    executorAddress: string;
    encPayload: string | null;
  } | null;
};

export type ChainHistorySegment = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  segmentIndex: number;
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  feeReturnPct: number | null;
  feeApr: number | null;
  closeReason: string | null;
};

export type LedgerEntry = {
  id: string;
  amount: string;
  type: string;
  reference: Record<string, unknown>;
  createdAt: string;
};
