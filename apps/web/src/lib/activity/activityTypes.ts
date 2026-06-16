import type { MintPlanRefreshContext } from "./refreshMintPlan";

export type MintPipelineStep =
  | "planning"
  | "swapping"
  | "minting"
  | "importing"
  | "saving"
  | "done"
  | "error";

export type MintActivity = {
  id: string;
  chainId: number;
  step: MintPipelineStep;
  labelA: string;
  labelB: string;
  startedAt: number;
  error?: string;
  positionId?: string;
  nftTokenId?: string;
  lastMintTxHash?: string;
  hasSwap: boolean;
};

export type ToastKind = "success" | "error" | "info";

export type Toast = {
  id: string;
  kind: ToastKind;
  message: string;
  linkTo?: string;
  linkLabel?: string;
  createdAt: number;
};

export type MintAutomationParams = {
  bufferTicks: number;
  bufferInsideEnabled: boolean;
  reinvestEnabled: boolean;
  reinvestThresholdPct: number;
};

export type PreMintSwapPlanPayload = {
  swapMode: "exact_in";
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  swapInWei: bigint;
  plannedWeiA: bigint;
  plannedWeiB: bigint;
};

export type MintCreateParams = {
  chainId: number;
  executorAddress: string;
  token0: `0x${string}`;
  token1: `0x${string}`;
  tokenASymbol: string;
  tokenBSymbol: string;
  labelA: string;
  labelB: string;
  decimalsA: number;
  decimalsB: number;
  aIsToken0: boolean;
  fee: number;
  tickLower: number;
  tickUpper: number;
  mintWeiA: bigint;
  mintWeiB: bigint;
  swapPlan: PreMintSwapPlanPayload | null;
  automation: MintAutomationParams;
  planRefresh?: MintPlanRefreshContext;
};

export const MINT_PIPELINE_STEPS_WITH_SWAP: MintPipelineStep[] = [
  "planning",
  "swapping",
  "minting",
  "importing",
  "saving",
];

export const MINT_PIPELINE_STEPS_NO_SWAP: MintPipelineStep[] = [
  "planning",
  "minting",
  "importing",
  "saving",
];

export function mintStepIndex(step: MintPipelineStep, hasSwap: boolean): number {
  if (step === "done" || step === "error") {
    return mintStepCount(hasSwap);
  }
  const order = hasSwap ? MINT_PIPELINE_STEPS_WITH_SWAP : MINT_PIPELINE_STEPS_NO_SWAP;
  const idx = order.indexOf(step);
  return idx >= 0 ? idx + 1 : 1;
}

export function mintStepCount(hasSwap: boolean): number {
  return hasSwap ? MINT_PIPELINE_STEPS_WITH_SWAP.length : MINT_PIPELINE_STEPS_NO_SWAP.length;
}
