import { apiFetch, readApiErrorBody } from "../api";
import { fetchPreMintSwapPlan, mapApiPlanToPreview } from "../mintPlan";
import type { MintCreateParams, PreMintSwapPlanPayload } from "./activityTypes";

export type MintPlanRefreshContext = {
  tokenASymbol: string;
  tokenBSymbol: string;
  sqrtPriceX96: string;
  ticksBelow: number;
  ticksAbove: number;
  /** 0–10000; fraction of on-chain balances to deploy (matches deposit slider). */
  depositScaleBps: number;
};

export type RefreshedMintPlan = {
  mintWeiA: bigint;
  mintWeiB: bigint;
  swapPlan: PreMintSwapPlanPayload | null;
};

function scaleBalance(wei: bigint, depositScaleBps: number): bigint {
  const bps = BigInt(Math.max(0, Math.min(10000, depositScaleBps)));
  return (wei * bps) / 10000n;
}

function toSwapPlanPayload(
  preview: ReturnType<typeof mapApiPlanToPreview>,
): PreMintSwapPlanPayload | null {
  if (!preview.swapPlan) return null;
  return {
    swapMode: "exact_in",
    tokenIn: preview.swapPlan.tokenIn,
    tokenOut: preview.swapPlan.tokenOut,
    swapInWei: preview.swapPlan.swapInWei,
    plannedWeiA: preview.plannedWeiA,
    plannedWeiB: preview.plannedWeiB,
  };
}

export async function refreshMintPlanFromChain(
  params: MintCreateParams,
  refresh: MintPlanRefreshContext,
): Promise<RefreshedMintPlan> {
  const balRes = await apiFetch(
    `/wallet/erc20-balances?chainId=${encodeURIComponent(String(params.chainId))}&tokenA=${encodeURIComponent(refresh.tokenASymbol)}&tokenB=${encodeURIComponent(refresh.tokenBSymbol)}`,
  );
  if (!balRes.ok) {
    throw new Error(await readApiErrorBody(balRes));
  }
  const bal = (await balRes.json()) as { balance0: string; balance1: string };
  const balance0 = scaleBalance(BigInt(bal.balance0), refresh.depositScaleBps);
  const balance1 = scaleBalance(BigInt(bal.balance1), refresh.depositScaleBps);
  if (balance0 <= 0n && balance1 <= 0n) {
    throw new Error("deposit_zero");
  }

  const tokenAAddress = (params.aIsToken0 ? params.token0 : params.token1) as `0x${string}`;
  const tokenBAddress = (params.aIsToken0 ? params.token1 : params.token0) as `0x${string}`;

  const result = await fetchPreMintSwapPlan({
    chainId: params.chainId,
    token0: params.token0,
    token1: params.token1,
    fee: params.fee,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    sqrtPriceX96: refresh.sqrtPriceX96,
    balance0: balance0.toString(),
    balance1: balance1.toString(),
    ticksBelow: refresh.ticksBelow,
    ticksAbove: refresh.ticksAbove,
  });
  if (!result.ok) {
    throw new Error(result.error);
  }

  const preview = mapApiPlanToPreview(
    result.api,
    tokenAAddress,
    tokenBAddress,
    params.labelA,
    params.labelB,
    params.decimalsA,
    params.decimalsB,
  );

  return {
    mintWeiA: preview.mintWeiA,
    mintWeiB: preview.mintWeiB,
    swapPlan: toSwapPlanPayload(preview),
  };
}
