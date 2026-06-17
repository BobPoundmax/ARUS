import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions, wallets } from "../../db/schema.js";
import type { Env } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { discoverNpmTokenIds } from "../uniswap/discover.js";
import {
  findFundedOrphanNftForMislinkedRow,
  reassignNftToPosition,
  type DiscoverExistingRow,
} from "../uniswap/discoverRebalance.js";
import { syncPositionFromChain } from "../uniswap/syncPosition.js";
import { ensureSegmentRolloverAfterRecoveryMint } from "../positionPerformanceService.js";
import { isRebalanceInFlightAutomation } from "./rebalanceInFlight.js";
import {
  clearRebalanceInFlight,
  clearRecoveryPending,
  positionHasAutoRebalanceEnabled,
  syncSnapshotFromAutomation,
} from "./rebalanceRecovery.js";
import { liquidityBigIntFromSyncSnapshot } from "../uniswap/rebalanceCalls.js";

export type NftTrackingDriftReason = "tracked_nft_empty_no_relink";

export type ReconcileNftTrackingResult =
  | { outcome: "ok" }
  | { outcome: "relinked"; oldNftTokenId: string; newNftTokenId: string }
  | { outcome: "drift"; reason: NftTrackingDriftReason };

function asAutomationRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function isNftTrackingDrift(automation: unknown): boolean {
  return Boolean(asAutomationRecord(automation).nftTrackingDriftAt);
}

export function readNftTrackingDriftReason(automation: unknown): NftTrackingDriftReason | null {
  const v = asAutomationRecord(automation).nftTrackingDriftReason;
  return v === "tracked_nft_empty_no_relink" ? v : null;
}

export function shouldNotifyNftTrackingDrift(automation: Record<string, unknown>): boolean {
  return !automation.nftTrackingDriftNotifiedAt;
}

export function markNftTrackingDriftNotified(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  return { ...automation, nftTrackingDriftNotifiedAt: new Date().toISOString() };
}

/** Disable auto-rebalance after we cannot relink the tracked NFT to a funded position. */
export function markAutomationAfterNftTrackingDrift(
  automation: Record<string, unknown>,
  reason: NftTrackingDriftReason = "tracked_nft_empty_no_relink",
): Record<string, unknown> {
  let next = clearRecoveryPending(clearRebalanceInFlight(automation));
  const ar = next.autoRebalance;
  if (ar && typeof ar === "object") {
    next = {
      ...next,
      autoRebalance: { ...(ar as Record<string, unknown>), enabled: false },
    };
  }
  return {
    ...next,
    nftTrackingDriftAt: new Date().toISOString(),
    nftTrackingDriftReason: reason,
  };
}

export function clearNftTrackingDriftFlags(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...automation };
  delete next.nftTrackingDriftAt;
  delete next.nftTrackingDriftReason;
  delete next.nftTrackingDriftNotifiedAt;
  return next;
}

/** Clear recovery/in-flight flags after a successful funded NFT relink. */
export function finalizeAutomationAfterSuccessfulNftRelink(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  return clearNftTrackingDriftFlags(clearRecoveryPending(clearRebalanceInFlight(automation)));
}

export async function cancelPendingAutomationJobsForPosition(
  db: Db,
  positionId: string,
): Promise<void> {
  await db
    .update(jobs)
    .set({
      status: "dead",
      lastError: "nft_tracking_drift",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(jobs.positionId, positionId),
        inArray(jobs.type, ["rebalance", "sync", "reinvest"]),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    );
}

export async function loadExecutorOwnedNftTokenIds(
  db: Db,
  env: Env,
  params: { userId: string; chainId: number },
): Promise<bigint[] | null> {
  const [w] = await db
    .select({ executorAddress: wallets.executorAddress })
    .from(wallets)
    .where(and(eq(wallets.userId, params.userId), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w?.executorAddress) return null;
  const client = getPublicClient(params.chainId, env);
  try {
    return await discoverNpmTokenIds(client, params.chainId, w.executorAddress as `0x${string}`);
  } catch {
    return null;
  }
}

export async function applyPositionNftRelink(
  db: Db,
  env: Env,
  params: { positionId: string; oldNftTokenId: string; newNftTokenId: string },
): Promise<void> {
  await reassignNftToPosition(db, params.positionId, params.newNftTokenId);
  const [pReassigned] = await db
    .select()
    .from(positions)
    .where(eq(positions.id, params.positionId))
    .limit(1);
  if (!pReassigned) return;
  await syncPositionFromChain(db, env, pReassigned, { skipExternalFeeCheck: true });
  const [pSynced] = await db
    .select()
    .from(positions)
    .where(eq(positions.id, params.positionId))
    .limit(1);
  if (!pSynced || pSynced.nftTokenId !== params.newNftTokenId) return;
  const autoRecord = asAutomationRecord(pSynced.automation);
  const rolled = ensureSegmentRolloverAfterRecoveryMint({
    automation: autoRecord,
    chainId: pSynced.chainId,
    oldNftTokenId: params.oldNftTokenId,
    newNftTokenId: params.newNftTokenId,
  });
  const finalized = finalizeAutomationAfterSuccessfulNftRelink(
    rolled !== autoRecord ? rolled : autoRecord,
  );
  await cancelPendingAutomationJobsForPosition(db, params.positionId);
  await db
    .update(positions)
    .set({ automation: finalized, status: "active" })
    .where(eq(positions.id, params.positionId));
}

/**
 * Keep DB `nftTokenId` aligned with the executor's funded NFT in the same pool.
 * When relink is impossible, callers should disable auto-rebalance and notify the user.
 */
export async function reconcilePositionNftTracking(
  db: Db,
  env: Env,
  params: {
    position: InferSelectModel<typeof positions>;
    ownedTokenIds: readonly bigint[];
    existingRows: DiscoverExistingRow[];
    inFlight: boolean;
  },
): Promise<ReconcileNftTrackingResult> {
  const automation = asAutomationRecord(params.position.automation);
  if (!positionHasAutoRebalanceEnabled(automation)) return { outcome: "ok" };

  const sync = syncSnapshotFromAutomation(automation);
  const trackedEmpty = liquidityBigIntFromSyncSnapshot(sync) === 0n;
  if (!trackedEmpty) return { outcome: "ok" };

  const recoveryActive =
    params.inFlight ||
    isRebalanceInFlightAutomation(automation) ||
    automation.recoveryPending === true;

  const row: DiscoverExistingRow = {
    id: params.position.id,
    nftTokenId: params.position.nftTokenId,
    status: params.position.status,
    automation: params.position.automation,
    createdAt: params.position.createdAt,
  };

  const fundedNft = await findFundedOrphanNftForMislinkedRow(env, {
    chainId: params.position.chainId,
    row,
    ownedTokenIds: params.ownedTokenIds,
    existingRows: params.existingRows,
    inFlightIds: new Set<string>(),
  });

  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "080184" },
    body: JSON.stringify({
      sessionId: "080184",
      runId: "pre-fix",
      hypothesisId: "A,B,D",
      location: "positionNftTracking.ts:reconcile",
      message: "nft tracking reconcile",
      data: {
        positionId: params.position.id,
        trackedNft: params.position.nftTokenId,
        fundedCandidate: fundedNft,
        ownedCount: params.ownedTokenIds.length,
        recoveryActive,
        trackedEmpty,
        inFlight: params.inFlight,
        recoveryPending: automation.recoveryPending === true,
        hasChain: Boolean(automation.positionChain),
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

  if (fundedNft) {
    const oldNftTokenId = params.position.nftTokenId;
    await applyPositionNftRelink(db, env, {
      positionId: params.position.id,
      oldNftTokenId,
      newNftTokenId: fundedNft,
    });
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "080184" },
      body: JSON.stringify({
        sessionId: "080184",
        runId: "pre-fix",
        hypothesisId: "A,D,E",
        location: "positionNftTracking.ts:reconcile:relinked",
        message: "nft relink applied",
        data: {
          positionId: params.position.id,
          oldNftTokenId,
          newNftTokenId: fundedNft,
          recoveryActive,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    return { outcome: "relinked", oldNftTokenId, newNftTokenId: fundedNft };
  }

  if (recoveryActive) return { outcome: "ok" };

  return { outcome: "drift", reason: "tracked_nft_empty_no_relink" };
}

export async function handleNftTrackingDrift(
  db: Db,
  params: {
    positionId: string;
    automation: Record<string, unknown>;
    reason: NftTrackingDriftReason;
  },
): Promise<Record<string, unknown>> {
  await cancelPendingAutomationJobsForPosition(db, params.positionId);
  return markAutomationAfterNftTrackingDrift(params.automation, params.reason);
}
