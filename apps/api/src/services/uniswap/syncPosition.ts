import { eq, type InferSelectModel } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { positions } from "../../db/schema.js";
import {
  applyExternalCollectFeeIfNeeded,
  applyFeeBillingWatermarkOnly,
} from "../../billing/platformFee.js";
import { applyPerformanceAfterSync, stampActiveSegmentExitInterimMetrics, pruneFailedRebalanceZeroSegments, bootstrapPositionChainIfMissing, parseChain } from "../positionPerformanceService.js";
import { isAutoRebalanceConfigValid, parseAutoRebalanceSettings } from "./autoRebalance.js";
import { isBurnedPositionReadError } from "./positionStatus.js";
import { readPositionSnapshot } from "./readPosition.js";
import { refreshPoolPriceInSyncSnapshot } from "./refreshPoolSnapshot.js";
import {
  hasPendingRebalanceJob,
  isRebalanceInFlightAutomation,
} from "../rebalance/rebalanceInFlight.js";
import {
  isRecoveryEligible,
  isPositionLifecycleTerminated,
  stampZeroLiquiditySyncSnapshot,
} from "../rebalance/rebalanceRecovery.js";

export type SyncPositionOptions = {
  /** Skip external-collect fee detection (after in-app collect/rebalance/close settlement). */
  skipExternalFeeCheck?: boolean;
};

export async function syncPositionFromChain(
  db: Db,
  env: Env,
  row: InferSelectModel<typeof positions>,
  options?: SyncPositionOptions,
): Promise<void> {
  const client = getPublicClient(row.chainId, env);
  const tokenId = BigInt(row.nftTokenId);
  let snap;
  try {
    snap = await readPositionSnapshot(client, row.chainId, tokenId);
  } catch (error) {
    if (isBurnedPositionReadError(error)) {
      const prev =
        row.automation && typeof row.automation === "object"
          ? (row.automation as Record<string, unknown>)
          : {};
      const prevSync =
        prev.syncSnapshot && typeof prev.syncSnapshot === "object"
          ? (prev.syncSnapshot as Record<string, unknown>)
          : null;
      const inFlightFlag =
        isRebalanceInFlightAutomation(row.automation) ||
        (await hasPendingRebalanceJob(db, row.id));
      const recoverableAuto =
        !isPositionLifecycleTerminated(row.status, row.automation) &&
        isRecoveryEligible(prev, row.status, prevSync);
      if (inFlightFlag || recoverableAuto) {
        const poolAddress = row.poolAddress as `0x${string}` | null;
        if (prevSync && poolAddress) {
          try {
            const refreshed = await refreshPoolPriceInSyncSnapshot(client, prevSync, poolAddress);
            await db
              .update(positions)
              .set({ automation: { ...prev, syncSnapshot: refreshed } })
              .where(eq(positions.id, row.id));
          } catch {
            /* keep existing snapshot */
          }
        }
        return;
      }
      const automation = stampZeroLiquiditySyncSnapshot(prev, prevSync);
      await db
        .update(positions)
        .set({ status: "closed", automation })
        .where(eq(positions.id, row.id));
      return;
    }
    throw error;
  }
  const prev =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : {};
  const syncSnapshot = {
    syncedAt: new Date().toISOString(),
    token0: snap.token0,
    token1: snap.token1,
    fee: snap.fee,
    tickLower: snap.tickLower,
    tickUpper: snap.tickUpper,
    liquidity: snap.liquidity,
    tokensOwed0: snap.tokensOwed0,
    tokensOwed1: snap.tokensOwed1,
    uncollectedFees0: snap.uncollectedFees0,
    uncollectedFees1: snap.uncollectedFees1,
    sqrtPriceX96: snap.sqrtPriceX96,
    poolTick: snap.poolTick,
    tickSpacing: snap.tickSpacing,
    poolLiquidity: snap.poolLiquidity,
    amount0: snap.amount0,
    amount1: snap.amount1,
  };
  const syncedAt = syncSnapshot.syncedAt as string;
  let automation: Record<string, unknown> = { ...prev };

  if (options?.skipExternalFeeCheck) {
    automation = applyFeeBillingWatermarkOnly(automation, row.chainId, syncSnapshot, syncedAt);
  } else {
    const ext = await applyExternalCollectFeeIfNeeded(db, env, {
      userId: row.userId,
      positionId: row.id,
      chainId: row.chainId,
      nftTokenId: row.nftTokenId,
      automation,
      syncSnapshot,
      syncedAt,
    });
    automation = ext.automation;
  }

  const previousSyncSnapshot =
    prev.syncSnapshot && typeof prev.syncSnapshot === "object"
      ? (prev.syncSnapshot as Record<string, unknown>)
      : null;

  automation = { ...automation, syncSnapshot };
  if (parseAutoRebalanceSettings(automation).enabled) {
    automation = bootstrapPositionChainIfMissing({
      automation,
      chainId: row.chainId,
      nftTokenId: row.nftTokenId,
      syncedAt,
    });
    // #region agent log
    if (!parseChain(prev.positionChain) && parseChain(automation.positionChain)) {
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "080184" },
        body: JSON.stringify({
          sessionId: "080184",
          runId: "pre-fix",
          hypothesisId: "B,C",
          location: "syncPosition.ts:bootstrapChain",
          message: "positionChain bootstrapped on sync",
          data: {
            positionId: row.id,
            nftTokenId: row.nftTokenId,
            segmentCount: parseChain(automation.positionChain)?.segments.length ?? 0,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
    }
    // #endregion
    automation = applyPerformanceAfterSync({
      automation,
      chainId: row.chainId,
      nftTokenId: row.nftTokenId,
      syncedAt,
      previousSyncSnapshot,
    });
    automation = stampActiveSegmentExitInterimMetrics(automation, {
      chainId: row.chainId,
      nowIso: syncedAt,
    });
    automation = pruneFailedRebalanceZeroSegments(automation);
  }
  const chainLiquidity = BigInt(snap.liquidity);
  const statusLower = row.status.trim().toLowerCase();
  const statusPatch: { status?: string } = {};
  if (
    !isPositionLifecycleTerminated(row.status, automation) &&
    chainLiquidity > 0n &&
    (statusLower === "closed" || statusLower === "inactive")
  ) {
    statusPatch.status = "active";
  }

  await db
    .update(positions)
    .set({
      poolAddress: snap.poolAddress ?? null,
      automation,
      ...statusPatch,
    })
    .where(eq(positions.id, row.id));
}
