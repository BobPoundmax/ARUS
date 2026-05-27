export type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: string | null;
  createdAt: string;
  usdCreditBalance: string;
  autoRebalanceHistoryCount: number;
  activeAutoCount: number;
  subscriptionMaxSlots: number | null;
  wallet: {
    mode: string;
    executorAddress: string;
    encPayload: string | null;
  } | null;
};

export type AdminUsersListResponse = {
  users: AdminUserRow[];
  total: number;
  limit: number;
  offset: number;
};

export type ChainHistorySegment = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  segmentIndex: number;
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  startUsd: string | null;
  endUsd: string | null;
  feesEarnedUsd: string | null;
  valueChangePctAtClose: number | null;
  feeReturnPct: number | null;
  feeApr: number | null;
  closeReason: string | null;
  hiddenByUserAt: string | null;
  segmentSource: "chain" | "archived";
};

export type AdminPositionChainHistory = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  chainStartedAt: string | null;
  chainStartUsd: string | null;
  hasActiveSegment: boolean;
  performance: {
    hasUsd: boolean;
    feePct: number | null;
    chainFeeApr: number | null;
    feeApr: number | null;
    activeSegmentValueChangePct: number | null;
  } | null;
  segments: ChainHistorySegment[];
};

export type LedgerEntry = {
  id: string;
  amount: string;
  type: string;
  reference: Record<string, unknown>;
  createdAt: string;
};

export type AdminUsersFilters = {
  search: string;
  createdFrom: string;
  createdTo: string;
  creditsMin: string;
  creditsMax: string;
  autoHistoryMin: string;
  autoHistoryMax: string;
  activeAutoMin: string;
  activeAutoMax: string;
};

export const EMPTY_ADMIN_USERS_FILTERS: AdminUsersFilters = {
  search: "",
  createdFrom: "",
  createdTo: "",
  creditsMin: "",
  creditsMax: "",
  autoHistoryMin: "",
  autoHistoryMax: "",
  activeAutoMin: "",
  activeAutoMax: "",
};

export const ADMIN_USERS_PAGE_SIZE = 10;
