import { apiFetch, readApiErrorBody } from "./api";

export type PreMintSwapPlanApiResponse = {
  swap: null | {
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: string;
    tokenInIsToken0: boolean;
    quotedAmountOut: string;
  };
  mintPreview: {
    amount0Desired: string;
    amount1Desired: string;
    liquidity: string;
  };
  postSwapBalances: { balance0: string; balance1: string };
};

export type MintPlanPreview = {
  mintWeiA: bigint;
  mintWeiB: bigint;
  swapPlan: {
    swapMode: "exact_in";
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    swapInWei: bigint;
    plannedWeiA: bigint;
    plannedWeiB: bigint;
    tokenInSymbol: string;
    tokenOutSymbol: string;
    tokenInDecimals: number;
  } | null;
  postSwapBalances?: { balance0: string; balance1: string };
};

export function sortTokensLowercase(
  a: `0x${string}`,
  b: `0x${string}`,
): [`0x${string}`, `0x${string}`] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

export function mapApiPlanToPreview(
  api: PreMintSwapPlanApiResponse,
  tokenAAddress: `0x${string}`,
  tokenBAddress: `0x${string}`,
  labelA: string,
  labelB: string,
  decimalsA: number,
  decimalsB: number,
): MintPlanPreview {
  const [token0] = sortTokensLowercase(tokenAAddress, tokenBAddress);
  const aIsToken0 = token0.toLowerCase() === tokenAAddress.toLowerCase();
  const mintWeiA = BigInt(aIsToken0 ? api.mintPreview.amount0Desired : api.mintPreview.amount1Desired);
  const mintWeiB = BigInt(aIsToken0 ? api.mintPreview.amount1Desired : api.mintPreview.amount0Desired);

  let swapPlan: MintPlanPreview["swapPlan"] = null;
  if (api.swap !== null) {
    const tokenInAddr = api.swap.tokenIn;
    const tokenOutAddr = api.swap.tokenOut;
    const tokenInIsA = tokenInAddr.toLowerCase() === tokenAAddress.toLowerCase();
    swapPlan = {
      swapMode: "exact_in",
      tokenIn: tokenInAddr,
      tokenOut: tokenOutAddr,
      swapInWei: BigInt(api.swap.amountIn),
      plannedWeiA: mintWeiA,
      plannedWeiB: mintWeiB,
      tokenInSymbol: tokenInIsA ? labelA : labelB,
      tokenOutSymbol: tokenInIsA ? labelB : labelA,
      tokenInDecimals: tokenInIsA ? decimalsA : decimalsB,
    };
  }

  return { mintWeiA, mintWeiB, swapPlan, postSwapBalances: api.postSwapBalances };
}

export async function fetchPreMintSwapPlan(params: {
  chainId: number;
  token0: `0x${string}`;
  token1: `0x${string}`;
  fee: number;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: string;
  balance0: string;
  balance1: string;
  ticksBelow: number;
  ticksAbove: number;
}): Promise<{ ok: true; api: PreMintSwapPlanApiResponse } | { ok: false; error: string }> {
  const res = await apiFetch("/positions/pre-mint-swap/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chainId: params.chainId,
      token0: params.token0,
      token1: params.token1,
      fee: params.fee,
      tickLower: params.tickLower,
      tickUpper: params.tickUpper,
      sqrtPriceX96: params.sqrtPriceX96,
      balance0: params.balance0,
      balance1: params.balance1,
      mode: "exact",
      ticksBelow: params.ticksBelow,
      ticksAbove: params.ticksAbove,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    try {
      const j = JSON.parse(errText) as { error?: string; detail?: string };
      if (j.error && j.detail) return { ok: false, error: `${j.error}: ${j.detail}` };
      if (j.error) return { ok: false, error: j.error };
    } catch {
      /* not JSON */
    }
    return { ok: false, error: errText || res.statusText };
  }

  return { ok: true, api: (await res.json()) as PreMintSwapPlanApiResponse };
}

export type ExecutePlan =
  | {
      mode: "wc";
      chainId: number;
      calls: Array<{ chainId: number; to: string; data: string; value: string }>;
    }
  | {
      mode: "pk";
      chainId: number;
      calls: Array<{ chainId: number; to: string; data: string; value: string }>;
    };

export async function prepareMintCalls(body: Record<string, unknown>): Promise<
  { ok: true; plan: ExecutePlan } | { ok: false; error: string }
> {
  const prep = await apiFetch("/positions/mint/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!prep.ok) {
    return { ok: false, error: await readApiErrorBody(prep) };
  }
  return { ok: true, plan: (await prep.json()) as ExecutePlan };
}
