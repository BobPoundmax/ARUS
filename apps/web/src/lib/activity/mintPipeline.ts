import {
  clampAutoRebalanceBufferSettings,
  resolveSuggestedAutoRebalanceTicks,
} from "@arus/domain";
import { apiFetch, readApiErrorBody } from "../api";
import { buildNextAutomation } from "../positionAutomation";
import { prepareMintCalls, type ExecutePlan } from "../mintPlan";
import { agentDebugLog } from "../agentDebugLog";
import { refreshMintPlanFromChain } from "./refreshMintPlan";
import { sendWcTransactionBatchAndWait } from "../walletconnect";
import type { MintAutomationParams, MintCreateParams, MintPipelineStep } from "./activityTypes";

const SWAP_SLIPPAGE_BPS = 50;
const MINT_DISCOVER_RETRY_DELAYS_MS = [1000, 1500, 2000, 2500, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000];

type MintedPositionRow = {
  id: string;
  nftTokenId: string;
  automation?: Record<string, unknown> | null;
};

type DiscoverMintResponse = {
  mintedNftTokenId?: string | null;
  importedPositionId?: string | null;
};

export type MintPipelineCallbacks = {
  onStep: (step: MintPipelineStep) => void;
  onSwapComplete?: (txHash: string) => void;
  onMintComplete?: (txHash: string) => void;
  onPositionImported?: (position: MintedPositionRow) => void;
};

async function fetchPositionById(positionId: string): Promise<MintedPositionRow | null> {
  const res = await apiFetch(`/positions/${positionId}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { position?: MintedPositionRow };
  return data.position ?? null;
}

async function fetchPositionNftTokenIds(chainId: number): Promise<Set<string>> {
  const res = await apiFetch(`/positions?chainId=${chainId}`);
  if (!res.ok) return new Set();
  const data = (await res.json()) as { positions?: Array<{ nftTokenId: string }> };
  return new Set((data.positions ?? []).map((p) => p.nftTokenId));
}

async function findNewlyDiscoveredPosition(
  chainId: number,
  nftTokenIdsBefore: Set<string>,
): Promise<MintedPositionRow | null> {
  const res = await apiFetch(`/positions?chainId=${chainId}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { positions?: MintedPositionRow[] };
  return (data.positions ?? []).find((p) => !nftTokenIdsBefore.has(p.nftTokenId)) ?? null;
}

async function importMintedPositionWithRetry(params: {
  chainId: number;
  address: string;
  lastMintTxHash: string;
  nftTokenIdsBefore: Set<string>;
  bufferTicks?: number;
}): Promise<MintedPositionRow | null> {
  for (let attempt = 0; attempt < MINT_DISCOVER_RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, MINT_DISCOVER_RETRY_DELAYS_MS[attempt]));
    }
    const disc = await apiFetch("/positions/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: params.chainId,
        address: params.address,
        lastMintTxHash: params.lastMintTxHash,
        fastMintImport: true,
        ...(params.bufferTicks !== undefined
          ? { mintAutomationDefaults: { bufferTicks: params.bufferTicks } }
          : {}),
      }),
    });
    if (!disc.ok) continue;
    const data = (await disc.json()) as DiscoverMintResponse;
    if (data.importedPositionId) {
      const imported = await fetchPositionById(data.importedPositionId);
      if (imported) return imported;
    }
    const fallback = await findNewlyDiscoveredPosition(params.chainId, params.nftTokenIdsBefore);
    if (fallback) return fallback;
  }
  return null;
}

async function patchPositionAutomation(
  position: MintedPositionRow,
  patch: Parameters<typeof buildNextAutomation>[1],
): Promise<MintedPositionRow> {
  const nextAutomation = buildNextAutomation(position.automation, patch);
  const res = await apiFetch(`/positions/${position.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ automation: nextAutomation }),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorBody(res));
  }
  const data = (await res.json()) as { position?: MintedPositionRow };
  return {
    ...position,
    automation: data.position?.automation ?? nextAutomation,
  };
}

async function persistMintAutomationSettings(
  position: MintedPositionRow,
  settings: MintAutomationParams & {
    ticksBelowPrice: number;
    ticksAbovePrice: number;
  },
): Promise<{ reinvestError?: string }> {
  const clamped = clampAutoRebalanceBufferSettings({
    bufferTicks: settings.bufferTicks,
    bufferInsideEnabled: settings.bufferInsideEnabled,
    ticksBelowPrice: settings.ticksBelowPrice,
    ticksAbovePrice: settings.ticksAbovePrice,
  });
  let current = await patchPositionAutomation(position, {
    bufferTicks: clamped.bufferTicks,
    bufferInsideEnabled: settings.bufferInsideEnabled,
    ticksBelowPrice: settings.ticksBelowPrice,
    ticksAbovePrice: settings.ticksAbovePrice,
    reinvestEnabled: false,
    reinvestThresholdPct: settings.reinvestThresholdPct,
  });

  if (!settings.reinvestEnabled) {
    return {};
  }

  try {
    await patchPositionAutomation(current, {
      enabled: true,
      reinvestEnabled: true,
      reinvestThresholdPct: settings.reinvestThresholdPct,
    });
    return {};
  } catch (e) {
    return { reinvestError: e instanceof Error ? e.message : String(e) };
  }
}

async function runPlanCalls(plan: ExecutePlan, chainId: number): Promise<string[]> {
  const calls = plan.calls;
  if (plan.mode === "wc") {
    const txHashes = await sendWcTransactionBatchAndWait(calls);
    for (const txHash of txHashes) {
      void apiFetch("/tx/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ txHash, chainId: plan.chainId }),
      });
    }
    return txHashes;
  }
  const exec = await apiFetch("/positions/mint/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ calls }),
  });
  if (!exec.ok) {
    throw new Error(await readApiErrorBody(exec));
  }
  const out = (await exec.json()) as { txHashes: string[] };
  for (const txHash of out.txHashes) {
    void apiFetch("/tx/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash, chainId }),
    });
  }
  return out.txHashes;
}

async function executeSwap(
  params: MintCreateParams,
  swapPlan: NonNullable<MintCreateParams["swapPlan"]>,
): Promise<string[]> {
  const amount0Desired = (params.aIsToken0 ? swapPlan.plannedWeiA : swapPlan.plannedWeiB).toString();
  const amount1Desired = (params.aIsToken0 ? swapPlan.plannedWeiB : swapPlan.plannedWeiA).toString();

  const prepared = await prepareMintCalls({
    chainId: params.chainId,
    token0: params.token0,
    token1: params.token1,
    fee: params.fee,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    amount0Desired,
    amount1Desired,
    amount0Min: "0",
    amount1Min: "0",
    mint: false,
    swap: {
      swapMode: swapPlan.swapMode,
      tokenIn: swapPlan.tokenIn,
      tokenOut: swapPlan.tokenOut,
      amountIn: swapPlan.swapInWei.toString(),
      slippageBps: SWAP_SLIPPAGE_BPS,
    },
  });

  if (!prepared.ok) {
    throw new Error(prepared.error);
  }
  return runPlanCalls(prepared.plan, params.chainId);
}

async function executeMint(params: MintCreateParams, mintWeiA: bigint, mintWeiB: bigint): Promise<string[]> {
  const amount0Desired = (params.aIsToken0 ? mintWeiA : mintWeiB).toString();
  const amount1Desired = (params.aIsToken0 ? mintWeiB : mintWeiA).toString();

  const prepared = await prepareMintCalls({
    chainId: params.chainId,
    token0: params.token0,
    token1: params.token1,
    fee: params.fee,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    amount0Desired,
    amount1Desired,
    amount0Min: "0",
    amount1Min: "0",
  });

  if (!prepared.ok) {
    agentDebugLog({
      hypothesisId: "H1,H3",
      location: "mintPipeline.ts:executeMint",
      message: "mint prepare failed",
      data: { error: prepared.error, amount0Desired, amount1Desired },
    });
    throw new Error(prepared.error);
  }
  agentDebugLog({
    hypothesisId: "H1,H2",
    location: "mintPipeline.ts:executeMint",
    message: "mint prepare ok",
    data: { mode: prepared.plan.mode, callCount: prepared.plan.calls.length },
  });
  return runPlanCalls(prepared.plan, params.chainId);
}

export async function runMintCreatePipeline(
  params: MintCreateParams,
  callbacks: MintPipelineCallbacks,
): Promise<{ position: MintedPositionRow | null; lastMintTxHash?: string; reinvestError?: string }> {
  callbacks.onStep("planning");
  agentDebugLog({
    hypothesisId: "H1,H2,H5",
    location: "mintPipeline.ts:runMintCreatePipeline",
    message: "pipeline started",
    data: {
      chainId: params.chainId,
      hasSwap: Boolean(params.swapPlan),
      fee: params.fee,
      tickLower: params.tickLower,
      tickUpper: params.tickUpper,
      mintWeiA: params.mintWeiA.toString(),
      mintWeiB: params.mintWeiB.toString(),
    },
  });

  let mintWeiA = params.mintWeiA;
  let mintWeiB = params.mintWeiB;
  let swapPlan = params.swapPlan;

  if (params.planRefresh) {
    const refreshed = await refreshMintPlanFromChain(params, params.planRefresh);
    mintWeiA = refreshed.mintWeiA;
    mintWeiB = refreshed.mintWeiB;
    swapPlan = refreshed.swapPlan;
    agentDebugLog({
      hypothesisId: "H1,H5",
      location: "mintPipeline.ts:runMintCreatePipeline",
      message: "plan refreshed from chain",
      data: {
        mintWeiA: mintWeiA.toString(),
        mintWeiB: mintWeiB.toString(),
        hasSwap: Boolean(swapPlan),
        swapInWei: swapPlan?.swapInWei.toString() ?? null,
      },
      runId: "post-fix",
    });
  }

  const nftTokenIdsBefore = await fetchPositionNftTokenIds(params.chainId);

  if (swapPlan) {
    callbacks.onStep("swapping");
    const swapHashes = await executeSwap(params, swapPlan);
    const swapTx = swapHashes[swapHashes.length - 1];
    if (swapTx) callbacks.onSwapComplete?.(swapTx);
    mintWeiA = swapPlan.plannedWeiA;
    mintWeiB = swapPlan.plannedWeiB;
    agentDebugLog({
      hypothesisId: "H1,H2",
      location: "mintPipeline.ts:runMintCreatePipeline",
      message: "swap completed",
      data: {
        swapTx,
        swapHashCount: swapHashes.length,
        plannedMintWeiA: mintWeiA.toString(),
        plannedMintWeiB: mintWeiB.toString(),
      },
      runId: "post-fix",
    });
  }

  callbacks.onStep("minting");
  let mintHashes: string[];
  try {
    mintHashes = await executeMint(params, mintWeiA, mintWeiB);
  } catch (mintErr) {
    const mintMsg = mintErr instanceof Error ? mintErr.message : String(mintErr);
    agentDebugLog({
      hypothesisId: "H1,H2,H3",
      location: "mintPipeline.ts:runMintCreatePipeline",
      message: "mint step failed",
      data: { error: mintMsg, mintWeiA: mintWeiA.toString(), mintWeiB: mintWeiB.toString() },
    });
    throw mintErr;
  }
  const lastMintTxHash = mintHashes.length > 0 ? mintHashes[mintHashes.length - 1] : undefined;
  if (!lastMintTxHash) {
    throw new Error("mint_tx_missing");
  }
  callbacks.onMintComplete?.(lastMintTxHash);
  agentDebugLog({
    hypothesisId: "H1,H4",
    location: "mintPipeline.ts:runMintCreatePipeline",
    message: "mint tx confirmed",
    data: { lastMintTxHash, mintHashCount: mintHashes.length },
  });

  callbacks.onStep("importing");
  const newPosition = await importMintedPositionWithRetry({
    chainId: params.chainId,
    address: params.executorAddress,
    lastMintTxHash,
    nftTokenIdsBefore,
    bufferTicks: params.automation.bufferTicks,
  });

  if (!newPosition) {
    agentDebugLog({
      hypothesisId: "H4,H5",
      location: "mintPipeline.ts:runMintCreatePipeline",
      message: "import failed after mint",
      data: { lastMintTxHash, nftCountBefore: nftTokenIdsBefore.size },
    });
    return { position: null, lastMintTxHash };
  }
  callbacks.onPositionImported?.(newPosition);

  callbacks.onStep("saving");
  const suggested = resolveSuggestedAutoRebalanceTicks(newPosition.automation);
  const persistResult = await persistMintAutomationSettings(newPosition, {
    ...params.automation,
    ticksBelowPrice: suggested.ticksBelowPrice,
    ticksAbovePrice: suggested.ticksAbovePrice,
  });

  callbacks.onStep("done");
  return { position: newPosition, lastMintTxHash, reinvestError: persistResult.reinvestError };
}

/** Resume import/saving after page refresh when mint tx already confirmed. */
export async function resumeMintImportPipeline(
  params: {
    chainId: number;
    executorAddress: string;
    lastMintTxHash: string;
    automation: MintAutomationParams;
    labelA: string;
    labelB: string;
  },
  callbacks: MintPipelineCallbacks,
): Promise<{ position: MintedPositionRow | null; reinvestError?: string }> {
  callbacks.onStep("importing");
  const nftTokenIdsBefore = await fetchPositionNftTokenIds(params.chainId);
  const newPosition = await importMintedPositionWithRetry({
    chainId: params.chainId,
    address: params.executorAddress,
    lastMintTxHash: params.lastMintTxHash,
    nftTokenIdsBefore,
    bufferTicks: params.automation.bufferTicks,
  });

  if (!newPosition) {
    return { position: null };
  }
  callbacks.onPositionImported?.(newPosition);

  callbacks.onStep("saving");
  const suggested = resolveSuggestedAutoRebalanceTicks(newPosition.automation);
  const persistResult = await persistMintAutomationSettings(newPosition, {
    ...params.automation,
    ticksBelowPrice: suggested.ticksBelowPrice,
    ticksAbovePrice: suggested.ticksAbovePrice,
  });

  callbacks.onStep("done");
  return { position: newPosition, reinvestError: persistResult.reinvestError };
}
