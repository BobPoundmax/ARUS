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
  principalChangePctAtClose: number | null;
  feeReturnPct: number | null;
  netBalanceChangePctAtClose: number | null;
  feeApr: number | null;
  closeReason: string | null;
};

export type PositionChainHistoryGroup = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  poolToken0: string | null;
  poolToken1: string | null;
  poolFee: number | null;
  chainStartedAt: string | null;
  chainStartUsd: string | null;
  hasActiveSegment: boolean;
  positionStatus?: string | null;
  recovering?: boolean;
  recoveryActionable?: boolean;
  recoveryLastFailureReason?: string | null;
  performance: {
    hasUsd: boolean;
    feePct: number | null;
    chainFeeApr: number | null;
    feeApr: number | null;
    activeSegmentValueChangePct: number | null;
  } | null;
  segments: ChainHistorySegment[];
};
