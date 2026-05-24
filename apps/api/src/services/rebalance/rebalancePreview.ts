import {
  computeAutoRebalanceTickRange,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
} from "../uniswap/autoRebalance.js";
import { buildRebalanceTxCalls } from "../uniswap/rebalanceCalls.js";
import { getPublicClient } from "../../lib/rpc.js";
import type { Env } from "../../lib/env.js";
import type { Db } from "../../db/client.js";
import { getUsdCreditBalance } from "../../billing/balance.js";
import { computeUncollectedUsd } from "../../billing/platformFee.js";
import { DEFAULT_PLATFORM_FEE_BPS, platformFeeUsd, usdRationalToNumber } from "@arus/domain";
import type { InferSelectModel } from "drizzle-orm";
import type { positions, wallets } from "../../db/schema.js";

export type RebalancePreviewDto = {
  mode: "pk" | "wc";
  autoRebalanceEnabled: boolean;
  useWorkerQueue: boolean;
  chainId: number;
  currentTickLower: number | null;
  currentTickUpper: number | null;
  poolTick: number | null;
  newTickLower: number | null;
  newTickUpper: number | null;
  bufferTicks: number;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
  preMintSwapMode: "heuristic" | "exact";
  txCount: number;
  usdCreditBalance: string | null;
  estimatedFeeUsd: string | null;
};

function platformFeeBpsFromEnv(): bigint {
  const raw = process.env.PLATFORM_FEE_BPS;
  if (raw === undefined || raw === "") return DEFAULT_PLATFORM_FEE_BPS;
  try {
    const n = BigInt(raw);
    if (n < 0n || n > 10_000n) return DEFAULT_PLATFORM_FEE_BPS;
    return n;
  } catch {
    return DEFAULT_PLATFORM_FEE_BPS;
  }
}

export async function buildRebalancePreview(
  db: Db,
  env: Env,
  params: {
    position: InferSelectModel<typeof positions>;
    wallet: InferSelectModel<typeof wallets>;
    userId: string;
  },
): Promise<RebalancePreviewDto | { error: string; detail?: string }> {
  const { position: p, wallet: w, userId } = params;
  const automation =
    p.automation && typeof p.automation === "object"
      ? (p.automation as Record<string, unknown>)
      : null;
  const syncSnapshot =
    automation?.syncSnapshot && typeof automation.syncSnapshot === "object"
      ? (automation.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) return { error: "missing_sync_snapshot" };

  const auto = parseAutoRebalanceSettings(automation);
  const syncParsed = parseSyncSnapshot(automation);
  const newRange = computeAutoRebalanceTickRange(syncParsed, auto);

  const usdCreditBalance = await getUsdCreditBalance(db, userId);
  const uncollected = computeUncollectedUsd(p.chainId, syncSnapshot);
  const fee =
    uncollected !== null
      ? platformFeeUsd(uncollected, platformFeeBpsFromEnv())
      : null;

  let txCount = 1;
  if (w.mode === "wc") {
    const publicClient = getPublicClient(p.chainId, env);
    const built = await buildRebalanceTxCalls(publicClient, {
      chainId: p.chainId,
      recipient: w.executorAddress as `0x${string}`,
      nftTokenId: BigInt(p.nftTokenId),
      automation,
    });
    if (!("calls" in built)) {
      return { error: built.error, detail: built.detail };
    }
    txCount = built.calls.length;
  }

  return {
    mode: w.mode === "pk" ? "pk" : "wc",
    autoRebalanceEnabled: auto.enabled,
    useWorkerQueue: auto.enabled,
    chainId: p.chainId,
    currentTickLower: syncParsed.tickLower,
    currentTickUpper: syncParsed.tickUpper,
    poolTick: syncParsed.poolTick,
    newTickLower: newRange?.tickLower ?? null,
    newTickUpper: newRange?.tickUpper ?? null,
    bufferTicks: auto.bufferTicks,
    ticksBelowPrice: auto.ticksBelowPrice,
    ticksAbovePrice: auto.ticksAbovePrice,
    preMintSwapMode: auto.preMintSwapMode,
    txCount,
    usdCreditBalance,
    estimatedFeeUsd:
      fee !== null ? (usdRationalToNumber(fee)?.toFixed(4) ?? null) : null,
  };
}
