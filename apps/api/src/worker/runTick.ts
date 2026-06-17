import { and, asc, desc, eq, isNull, lte, or, type InferSelectModel, type SQL } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { jobs, positionDelegations, positions, wallets } from "../db/schema.js";
import type { Db } from "../db/client.js";
import type { Env } from "../lib/env.js";
import { decryptPrivateKey } from "../lib/pkCrypto.js";
import { getChain, getPublicClient, getWalletClient } from "../lib/rpc.js";
import {
  buildRebalancePipelineCalls,
  isPositionValueBelowDepositThreshold,
  isRecoveryMintUnderdeployedForAutomation,
  liquidityBigIntFromSyncSnapshot,
  needsCollectOnly,
  readWalletTokenBalances,
  resolveExitProceedsForTailStage,
  type RebalancePipelineStage,
  type TailTotalsSource,
} from "../services/uniswap/rebalanceCalls.js";
import { parseMintedNpmTokenIdFromReceipt } from "../services/uniswap/mintReceipt.js";
import { extractMintedNpmTokenId } from "../services/uniswap/mintFromReceipt.js";
import { readPositionSnapshot } from "../services/uniswap/readPosition.js";
import {
  computeDistanceOutsideRange,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
  shouldTriggerAutoRebalance,
} from "../services/uniswap/autoRebalance.js";
import { computeDistanceInsideToBoundary, clampAutoRebalanceBufferSettings } from "@arus/domain";
import { shouldTriggerReinvest } from "@arus/domain";
import { applyManualActionFee } from "../billing/platformFee.js";
import { buildReinvestPipelineCalls } from "../services/uniswap/reinvestCalls.js";
import { getTokenMetaForSync } from "../services/positionPerformanceService.js";
import {
  finalizeReinvestInFlightFlags,
  hasPendingReinvestJob,
  isReinvestInFlightAutomation,
  markReinvestInFlight,
} from "../services/rebalance/reinvestInFlight.js";
import { getUsdCreditBalance } from "../billing/balance.js";
import { creditBalanceIsZeroOrNegative } from "../billing/platformFee.js";
import {
  collectChainIdsForRateRefresh,
  refreshNativeUsdRates,
} from "../billing/nativeUsdRates.js";
import {
  assertSufficientCreditForEstimatedGas,
  debitRelayerGasFromReceipts,
  estimateDelegateRebalanceGasUsd,
  InsufficientCreditForGasError,
  loadNativeUsdRateForChain,
} from "../billing/relayerGasBilling.js";
import {
  getBillingPausedUserIdSet,
  isUserBillingCreditPaused,
  refreshBillingCreditPaused,
} from "../billing/creditPause.js";
import { processSubscriptionRenewals } from "../billing/subscription.js";
import {
  notifyInsufficientCredit,
  notifyInsufficientCreditForGas,
  notifyRebalanceSuccess,
  notifyRecoveryFailure,
  notifyNftTrackingDrift,
} from "../lib/telegramNotify.js";
import { planDelegateExecution } from "../services/delegation/planDelegateExecution.js";
import { syncPositionFromChain } from "../services/uniswap/syncPosition.js";
import { applyRebalanceMintTokenIdUpdate } from "../services/uniswap/postRebalanceMint.js";
import { stampSegmentCloseFromAutomation, stampActiveSegmentExitInterimMetrics, ensureSegmentRolloverAfterRecoveryMint } from "../services/positionPerformanceService.js";
import {
  finalizeRebalanceInFlightFlags,
  hasPendingRebalanceJob,
  markRebalanceInFlight,
} from "../services/rebalance/rebalanceInFlight.js";
import {
  abandonRecoveryAfterMaxFailures,
  clearRecoveryPending,
  enqueueRebalanceRecoveryIfNeeded,
  incrementRecoveryTailAttempt,
  readRecoveryTailAttempts,
  RECOVERY_MAX_TAIL_ATTEMPTS,
  isPositionLifecycleTerminated,
  markRecoveryPending,
  positionHasAutoRebalanceEnabled,
  setRecoveryLastFailureReason,
  shouldCancelStaleAutoRebalanceJob,
  shouldEnqueueClosedPositionForSync,
} from "../services/rebalance/rebalanceRecovery.js";
import { fetchRecoveryWalletBalances } from "../services/rebalance/recoveryWallet.js";
import {
  handleNftTrackingDrift,
  loadExecutorOwnedNftTokenIds,
  reconcilePositionNftTracking,
} from "../services/rebalance/positionNftTracking.js";
import { classifyWorkerError, computeRunAfterFromBackoff, isFatalWorkerMessage } from "./jobRetry.js";
import {
  computeExitProceedsFromAutomation,
  exitProceedsFromSaga,
  exitProceedsToSagaStrings,
  mergeRebalanceSagaPayload,
  parseRebalanceSaga,
} from "./rebalanceSaga.js";
import { resolveTxFees } from "./txGas.js";
import { getActiveDelegationForPosition } from "../services/delegation/delegationService.js";
import {
  executeDelegateRebalanceBatch,
  rotateDelegateTokenId,
} from "../services/delegation/executeDelegateRebalance.js";

const JOB_BATCH_LIMIT = 20;

/** Injected dependencies (overridable in tests). */
export const workerTickDeps = {
  syncPositionFromChain,
  buildRebalancePipelineCalls,
  buildReinvestPipelineCalls,
  readWalletTokenBalances,
  parseMintedNpmTokenIdFromReceipt,
  resolveTxFees,
  getPublicClient,
  getWalletClient,
  decryptPrivateKey,
  privateKeyToAccount,
  executeDelegateRebalanceBatch,
  rotateDelegateTokenId,
  getActiveDelegationForPosition,
  applyRebalanceMintTokenIdUpdate,
  readPositionSnapshot,
};

export type RunWorkerTickOptions = {
  /** Skip phase 0 (used by tests that seed jobs directly). */
  skipEnqueueAutoRebalanceSyncJobs?: boolean;
  /** Skip the second pass that only processes rebalance jobs (tests / isolation). */
  skipRebalanceSecondBatch?: boolean;
};

export async function hasPendingSyncForPosition(db: Db, positionId: string): Promise<boolean> {
  const dup = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.type, "sync"), eq(jobs.positionId, positionId), eq(jobs.status, "pending")))
    .limit(1);
  return dup.length > 0;
}

/**
 * Enqueue one pending `sync` job per active or recoverable closed position with auto-rebalance enabled,
 * unless a pending `sync` for that position already exists.
 */
export async function enqueueAutoRebalanceSyncJobs(db: Db): Promise<number> {
  const rows = await db
    .select()
    .from(positions)
    .where(or(eq(positions.status, "active"), eq(positions.status, "closed")));
  const userIds = [...new Set(rows.map((p) => p.userId))];
  const pausedUsers = await getBillingPausedUserIdSet(db, userIds);
  let inserted = 0;
  for (const p of rows) {
    if (pausedUsers.has(p.userId)) continue;
    if (isPositionLifecycleTerminated(p.status, p.automation)) continue;
    if (!positionHasAutoRebalanceEnabled(p.automation)) continue;
    const statusLower = p.status.trim().toLowerCase();
    if (statusLower === "closed" && !shouldEnqueueClosedPositionForSync(p.automation, p.status)) {
      continue;
    }
    if (await hasPendingSyncForPosition(db, p.id)) continue;
    await db.insert(jobs).values({
      type: "sync",
      positionId: p.id,
      userId: p.userId,
      status: "pending",
      runAfter: new Date(),
    });
    inserted += 1;
  }
  return inserted;
}

function syncSnapshotFromPosition(automation: unknown): Record<string, unknown> | null {
  const automationObj = automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  const s = automationObj?.syncSnapshot;
  return s && typeof s === "object" ? (s as Record<string, unknown>) : null;
}

/**
 * Handle a rebalance job that aborted before minting because the deployable value was below the
 * deposit threshold. Funds stay safely in the wallet; we count it as a recovery attempt and abandon
 * the position after the max number of failures instead of churning into dust positions.
 */
async function handleRebalanceMintBelowThreshold(
  db: Db,
  env: Env,
  job: InferSelectModel<typeof jobs>,
): Promise<void> {
  await db
    .update(jobs)
    .set({
      status: "failed",
      attempts: job.maxAttempts,
      lastError: "rebalance_mint_below_deposit_threshold",
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, job.id));
  if (!job.positionId) return;
  await finalizeRebalanceInFlightFlags(db, job.positionId);
  const [pRow] = await db
    .select()
    .from(positions)
    .where(eq(positions.id, job.positionId))
    .limit(1);
  if (!pRow) return;
  const base =
    pRow.automation && typeof pRow.automation === "object"
      ? (pRow.automation as Record<string, unknown>)
      : {};
  const nextAttempts = readRecoveryTailAttempts(base) + 1;
  if (nextAttempts >= RECOVERY_MAX_TAIL_ATTEMPTS) {
    const abandoned = abandonRecoveryAfterMaxFailures(base, pRow.chainId);
    await db
      .update(positions)
      .set({ status: "closed", automation: abandoned })
      .where(eq(positions.id, job.positionId));
    if (job.userId) {
      await notifyRecoveryFailure(env, db, {
        userId: job.userId,
        positionId: job.positionId,
        label: pRow.label,
        chainId: pRow.chainId,
        reason: "max_attempts",
        automation: abandoned,
      });
    }
  } else {
    const bumped = incrementRecoveryTailAttempt(
      setRecoveryLastFailureReason(base, "mint_underdeployed"),
    );
    await db
      .update(positions)
      .set({ automation: bumped })
      .where(eq(positions.id, job.positionId));
  }
}

async function processOnePendingBatch(
  db: Db,
  env: Env,
  opts?: { rebalanceOnly?: boolean },
): Promise<number> {
  const now = new Date();
  const pendingWhere = opts?.rebalanceOnly
    ? and(
        or(eq(jobs.type, "rebalance"), eq(jobs.type, "reinvest")),
        eq(jobs.status, "pending"),
        lte(jobs.runAfter, now),
      )
    : and(eq(jobs.status, "pending"), lte(jobs.runAfter, now));
  const pending = await db
    .select()
    .from(jobs)
    .where(pendingWhere)
    .orderBy(asc(jobs.runAfter), asc(jobs.createdAt))
    .limit(JOB_BATCH_LIMIT);

  let processed = 0;
  for (const job of pending) {
    await db
      .update(jobs)
      .set({ status: "running", updatedAt: new Date() })
      .where(eq(jobs.id, job.id));

    try {
      if (job.type === "sync") {
        if (!job.positionId) {
          throw new Error("sync_job_missing_position_id");
        }
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) {
          throw new Error("position_not_found");
        }
        await workerTickDeps.syncPositionFromChain(db, env, p);
        let [fresh] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, p.id))
          .limit(1);
        if (fresh) {
          const ownedNfts = await loadExecutorOwnedNftTokenIds(db, env, {
            userId: fresh.userId,
            chainId: fresh.chainId,
          });
          if (ownedNfts && ownedNfts.length > 0) {
            const siblingRows = await db
              .select({
                id: positions.id,
                nftTokenId: positions.nftTokenId,
                status: positions.status,
                automation: positions.automation,
                createdAt: positions.createdAt,
              })
              .from(positions)
              .where(
                and(eq(positions.userId, fresh.userId), eq(positions.chainId, fresh.chainId)),
              );
            const inFlight = await hasPendingRebalanceJob(db, fresh.id);
            const tracking = await reconcilePositionNftTracking(db, env, {
              position: fresh,
              ownedTokenIds: ownedNfts,
              existingRows: siblingRows,
              inFlight,
            });
            if (tracking.outcome === "relinked") {
              console.info(
                JSON.stringify({
                  event: "nft_tracking_relinked",
                  positionId: fresh.id,
                  oldNft: tracking.oldNftTokenId,
                  newNft: tracking.newNftTokenId,
                }),
              );
              [fresh] = await db
                .select()
                .from(positions)
                .where(eq(positions.id, p.id))
                .limit(1);
            } else if (tracking.outcome === "drift" && fresh) {
              const automationRecord =
                fresh.automation && typeof fresh.automation === "object"
                  ? (fresh.automation as Record<string, unknown>)
                  : {};
              const nextAutomation = await handleNftTrackingDrift(db, {
                positionId: fresh.id,
                automation: automationRecord,
                reason: tracking.reason,
              });
              await db
                .update(positions)
                .set({ automation: nextAutomation })
                .where(eq(positions.id, fresh.id));
              await notifyNftTrackingDrift(env, db, {
                userId: fresh.userId,
                positionId: fresh.id,
                label: fresh.label,
                chainId: fresh.chainId,
                trackedNftTokenId: fresh.nftTokenId,
                reason: tracking.reason,
                automation: nextAutomation,
              });
              [fresh] = await db
                .select()
                .from(positions)
                .where(eq(positions.id, p.id))
                .limit(1);
            }
          }
        }
        if (fresh) {
          const auto = parseAutoRebalanceSettings(fresh.automation);
          const sync = parseSyncSnapshot(fresh.automation);
          const creditPaused = await isUserBillingCreditPaused(db, fresh.userId);
          const syncRecordForLiq =
            fresh.automation && typeof fresh.automation === "object"
              ? (fresh.automation as Record<string, unknown>).syncSnapshot
              : null;
          const syncRecordObj =
            syncRecordForLiq && typeof syncRecordForLiq === "object"
              ? (syncRecordForLiq as Record<string, unknown>)
              : null;
          const zeroLiquidity = liquidityBigIntFromSyncSnapshot(syncRecordObj) === 0n;
          const freshAutomationRecord =
            fresh.automation && typeof fresh.automation === "object"
              ? (fresh.automation as Record<string, unknown>)
              : null;
          const positionIsDust = isPositionValueBelowDepositThreshold(
            fresh.chainId,
            freshAutomationRecord,
          );
          if (positionIsDust) {
            console.info(
              JSON.stringify({
                event: "auto_rebalance_skip_dust_position",
                positionId: fresh.id,
                chainId: fresh.chainId,
              }),
            );
          }
          const clamped = clampAutoRebalanceBufferSettings({
            bufferTicks: auto.bufferTicks,
            bufferInsideEnabled: auto.bufferInsideEnabled,
            ticksBelowPrice: auto.ticksBelowPrice,
            ticksAbovePrice: auto.ticksAbovePrice,
          });
          const autoForTrigger = { ...auto, bufferTicks: clamped.bufferTicks };
          if (
            !creditPaused &&
            shouldTriggerAutoRebalance(autoForTrigger, sync) &&
            !zeroLiquidity &&
            !positionIsDust
          ) {
            const automationRecord =
              fresh.automation && typeof fresh.automation === "object"
                ? (fresh.automation as Record<string, unknown>)
                : null;
            if (await hasPendingRebalanceJob(db, fresh.id)) {
              console.info(
                JSON.stringify({
                  event: "auto_rebalance_skip_active_job",
                  positionId: fresh.id,
                  chainId: fresh.chainId,
                }),
              );
            } else {
              const usdCreditBalance = await getUsdCreditBalance(db, fresh.userId);
              if (creditBalanceIsZeroOrNegative(usdCreditBalance)) {
                console.info(
                  JSON.stringify({
                    event: "auto_rebalance_skip_insufficient_credit",
                    positionId: fresh.id,
                    chainId: fresh.chainId,
                    userId: fresh.userId,
                  }),
                );
              } else {
                const stamped = stampSegmentCloseFromAutomation(automationRecord, fresh.chainId);
                let automationToPersist = stamped ?? automationRecord;
                if (automationToPersist) {
                  automationToPersist = markRebalanceInFlight(automationToPersist, "rebalance");
                }
                if (automationToPersist && automationToPersist !== automationRecord) {
                  await db
                    .update(positions)
                    .set({ automation: automationToPersist })
                    .where(eq(positions.id, fresh.id));
                }
                const distanceOutside = computeDistanceOutsideRange(sync);
                const distanceInside = computeDistanceInsideToBoundary(sync);
                console.info(
                  JSON.stringify({
                    event: "auto_rebalance_trigger",
                    positionId: fresh.id,
                    chainId: fresh.chainId,
                    bufferTicks: auto.bufferTicks,
                    bufferInsideEnabled: auto.bufferInsideEnabled,
                    distanceOutside,
                    distanceInside,
                  }),
                );
                await db.insert(jobs).values({
                  type: "rebalance",
                  positionId: fresh.id,
                  userId: fresh.userId,
                  status: "pending",
                  runAfter: new Date(),
                });
              }
            }
          } else if (!creditPaused && auto.enabled) {
            const automationRecord =
              fresh.automation && typeof fresh.automation === "object"
                ? (fresh.automation as Record<string, unknown>)
                : null;
            const syncRecordForRecovery =
              automationRecord?.syncSnapshot && typeof automationRecord.syncSnapshot === "object"
                ? (automationRecord.syncSnapshot as Record<string, unknown>)
                : null;
            const recoveryWallet = await fetchRecoveryWalletBalances(db, env, {
              userId: fresh.userId,
              chainId: fresh.chainId,
              syncSnapshot: syncRecordForRecovery,
            });
            const recovered = await enqueueRebalanceRecoveryIfNeeded(db, {
              positionId: fresh.id,
              userId: fresh.userId,
              status: fresh.status,
              chainId: fresh.chainId,
              automation: automationRecord,
              wallet: recoveryWallet,
            });
            if (!recovered && auto.reinvest.enabled) {
              const syncRecord =
                automationRecord?.syncSnapshot && typeof automationRecord.syncSnapshot === "object"
                  ? (automationRecord.syncSnapshot as Record<string, unknown>)
                  : null;
              let meta: ReturnType<typeof getTokenMetaForSync> = null;
              if (syncRecord) {
                try {
                  meta = getTokenMetaForSync(fresh.chainId, syncRecord);
                } catch {
                  meta = null;
                }
              }
              if (
                meta &&
                syncRecord &&
                shouldTriggerReinvest(
                  { autoRebalanceEnabled: auto.enabled, reinvest: auto.reinvest },
                  syncRecord,
                  meta,
                )
              ) {
                const pendingRebalance = await db
                  .select({ id: jobs.id })
                  .from(jobs)
                  .where(
                    and(
                      eq(jobs.type, "rebalance"),
                      eq(jobs.positionId, fresh.id),
                      or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
                    ),
                  )
                  .limit(1);
                const pendingReinvest = await hasPendingReinvestJob(db, fresh.id);
                if (!pendingRebalance[0] && !pendingReinvest) {
                  await db.insert(jobs).values({
                    type: "reinvest",
                    positionId: fresh.id,
                    userId: fresh.userId,
                    status: "pending",
                    runAfter: new Date(),
                  });
                }
              }
            }
          }
        }
        await db
          .update(jobs)
          .set({
            status: "completed",
            updatedAt: new Date(),
            lastError: null,
          })
          .where(eq(jobs.id, job.id));
        processed += 1;
      } else if (job.type === "rebalance") {
        if (!job.positionId || !job.userId) {
          throw new Error("rebalance_job_missing_context");
        }
        const [p0] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p0) throw new Error("position_not_found");
        await workerTickDeps.syncPositionFromChain(db, env, p0);
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) throw new Error("position_not_found");

        const oldNftTokenIdAtStart = p.nftTokenId;

        const rebalanceAutomation =
          p.automation && typeof p.automation === "object"
            ? (p.automation as Record<string, unknown>)
            : null;
        const stampedRebalance = stampSegmentCloseFromAutomation(rebalanceAutomation, p.chainId);
        if (stampedRebalance && stampedRebalance !== rebalanceAutomation) {
          await db
            .update(positions)
            .set({ automation: stampedRebalance })
            .where(eq(positions.id, p.id));
          p.automation = stampedRebalance;
        }

        const usdCreditBalance = await getUsdCreditBalance(db, job.userId);
        if (creditBalanceIsZeroOrNegative(usdCreditBalance)) {
          const pauseRefresh = await refreshBillingCreditPaused(db, job.userId);
          if (pauseRefresh.becamePaused) {
            await notifyInsufficientCredit(env, db, job.userId);
          }
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "insufficient_credit_for_rebalance",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const [w] = await db
          .select()
          .from(wallets)
          .where(and(eq(wallets.userId, job.userId), isNull(wallets.revokedAt)))
          .orderBy(desc(wallets.createdAt))
          .limit(1);
        if (!w) {
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "wallet_required",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const auto = parseAutoRebalanceSettings(p.automation);
        const jobPayload =
          job.payload && typeof job.payload === "object"
            ? (job.payload as Record<string, unknown>)
            : {};
        const isManualRebalance = jobPayload.source === "manual";
        const sagaForStaleCheck = parseRebalanceSaga(job.payload);
        const syncSnapshotForStale = syncSnapshotFromPosition(p.automation);
        if (
          !isManualRebalance &&
          shouldCancelStaleAutoRebalanceJob({
            saga: sagaForStaleCheck,
            syncSnapshot: syncSnapshotForStale,
            auto,
          })
        ) {
          await db
            .update(jobs)
            .set({
              status: "completed",
              updatedAt: new Date(),
              lastError: null,
              payload: null,
            })
            .where(eq(jobs.id, job.id));
          if (job.positionId) {
            await finalizeRebalanceInFlightFlags(db, job.positionId);
          }
          processed += 1;
          continue;
        }

        const saga = sagaForStaleCheck;
        const publicClient = workerTickDeps.getPublicClient(p.chainId, env);
        const recipient = w.executorAddress as `0x${string}`;
        const useDelegate = w.mode === "wc";
        let delegationRow: Awaited<ReturnType<typeof getActiveDelegationForPosition>> | null = null;
        if (useDelegate) {
          delegationRow = await workerTickDeps.getActiveDelegationForPosition(db, p.id);
          if (!delegationRow) {
            await db
              .update(jobs)
              .set({
                status: "failed",
                attempts: job.maxAttempts,
                lastError: "wc_delegation_required",
                updatedAt: new Date(),
              })
              .where(eq(jobs.id, job.id));
            processed += 1;
            continue;
          }
        } else if (w.mode !== "pk" || !w.encPayload) {
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "pk_wallet_required",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const pkHex = useDelegate
          ? null
          : (workerTickDeps.decryptPrivateKey(w.encPayload!, env.PK_ENCRYPTION_KEY) as `0x${string}`);
        const account = pkHex ? workerTickDeps.privateKeyToAccount(pkHex) : null;
        if (account && account.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
          throw new Error("wallet_mismatch");
        }
        const chain = getChain(p.chainId);
        if (!chain) throw new Error("unsupported_chain");
        const walletClient = pkHex ? workerTickDeps.getWalletClient(p.chainId, env, pkHex) : null;

        let positionAutomation = p.automation;

        const isRecoveryJob = jobPayload.source === "recovery";
        let stage: RebalancePipelineStage;
        let syncedFromChain = false;
        if (isRecoveryJob) {
          // Recovery must never tail-mint wallet dust while the NFT still holds
          // liquidity. Read fresh on-chain state and exit-first if anything is
          // still deployed, regardless of a (possibly stale) forced "tail" stage.
          await workerTickDeps.syncPositionFromChain(db, env, p, { skipExternalFeeCheck: true });
          const [pFresh] = await db
            .select()
            .from(positions)
            .where(eq(positions.id, p.id))
            .limit(1);
          if (pFresh) {
            positionAutomation = pFresh.automation;
          }
          syncedFromChain = true;
          const freshSnapshot = syncSnapshotFromPosition(positionAutomation);
          const freshLiquidity = liquidityBigIntFromSyncSnapshot(freshSnapshot);
          const freshCollectOnly = freshSnapshot ? needsCollectOnly(freshSnapshot) : false;
          stage = freshLiquidity > 0n || freshCollectOnly ? "exit" : "tail";
        } else if (saga?.stage === "tail") {
          stage = "tail";
        } else {
          let syncSnapshotProbe = syncSnapshotFromPosition(positionAutomation);
          const liqProbe = liquidityBigIntFromSyncSnapshot(syncSnapshotProbe);
          const collectOnlyProbe = syncSnapshotProbe ? needsCollectOnly(syncSnapshotProbe) : false;
          if (liqProbe > 0n || collectOnlyProbe) {
            stage = "exit";
          } else {
            stage = "tail";
          }
        }

        const initialResolvedStage = stage;

        if (stage === "exit" && !syncedFromChain) {
          await workerTickDeps.syncPositionFromChain(db, env, p, { skipExternalFeeCheck: true });
          const [pFresh] = await db
            .select()
            .from(positions)
            .where(eq(positions.id, p.id))
            .limit(1);
          if (pFresh) {
            positionAutomation = pFresh.automation;
          }
        }

        const syncSnapshot = syncSnapshotFromPosition(positionAutomation);
        if (!syncSnapshot) {
          throw new Error("missing_sync_snapshot");
        }

        const tokenId = BigInt(p.nftTokenId);
        const sagaExitProceeds = exitProceedsFromSaga(saga);
        const snapshotExitProceeds = computeExitProceedsFromAutomation(positionAutomation);
        const exitProceeds = sagaExitProceeds ?? snapshotExitProceeds;

        let walletBalance0: bigint | undefined;
        let walletBalance1: bigint | undefined;
        if (stage === "tail") {
          const token0 = syncSnapshot.token0 as `0x${string}`;
          const token1 = syncSnapshot.token1 as `0x${string}`;
          const wb = await workerTickDeps.readWalletTokenBalances(publicClient, token0, token1, recipient);
          walletBalance0 = wb.balance0;
          walletBalance1 = wb.balance1;
        }

        const recoveryPendingAutomation =
          positionAutomation && typeof positionAutomation === "object"
            ? (positionAutomation as Record<string, unknown>).recoveryPending === true
            : false;

        const tailTotalsSource: TailTotalsSource | undefined =
          stage === "tail" &&
          walletBalance0 !== undefined &&
          walletBalance1 !== undefined &&
          (isRecoveryJob || recoveryPendingAutomation)
            ? "wallet"
            : undefined;

        const forceExactPreMintSwap = !isManualRebalance && auto.preMintSwapMode === "exact";

        let built = await workerTickDeps.buildRebalancePipelineCalls(publicClient, {
          chainId: p.chainId,
          recipient,
          nftTokenId: tokenId,
          automation: positionAutomation,
          stage,
          walletBalance0,
          walletBalance1,
          exitProceeds0: exitProceeds?.amount0,
          exitProceeds1: exitProceeds?.amount1,
          tailTotalsSource,
          forceExactPreMintSwap,
        });

        /** True when exit planner had nothing on-chain and we immediately switched to tail in this same pass. */
        let recoveredTailWithoutExitTxs = false;
        if (built && "error" in built && built.error === "exit_stage_nothing_pending") {
          recoveredTailWithoutExitTxs = true;
          stage = "tail";
          const token0 = syncSnapshot.token0 as `0x${string}`;
          const token1 = syncSnapshot.token1 as `0x${string}`;
          const wb = await workerTickDeps.readWalletTokenBalances(publicClient, token0, token1, recipient);
          const recoveredProceeds = computeExitProceedsFromAutomation(positionAutomation);
          built = await workerTickDeps.buildRebalancePipelineCalls(publicClient, {
            chainId: p.chainId,
            recipient,
            nftTokenId: tokenId,
            automation: positionAutomation,
            stage: "tail",
            walletBalance0: wb.balance0,
            walletBalance1: wb.balance1,
            exitProceeds0: recoveredProceeds?.amount0,
            exitProceeds1: recoveredProceeds?.amount1,
            tailTotalsSource: isRecoveryJob ? "wallet" : undefined,
            forceExactPreMintSwap,
          });
        }

        if (!built || !("calls" in built)) {
          const f = built as { error: string; detail?: string };
          throw new Error(f.detail ? `${f.error}:${f.detail}` : f.error);
        }

        const txCalls = built.calls;
        const batchHashes: string[] = [];
        let mintTokenIdLinked = !built.endsWithMint;
        let lastReceipt: Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>> | null =
          null;
        const delegateGasReceipts: { hash: string; receipt: Awaited<
          ReturnType<typeof publicClient.waitForTransactionReceipt>
        > }[] = [];
        let delegateGasRate: Awaited<ReturnType<typeof loadNativeUsdRateForChain>> | null = null;

        if (useDelegate && delegationRow) {
          const delegateAddress = delegationRow.delegateAddress as `0x${string}`;
          const onChainDelegationId = BigInt(delegationRow.onChainDelegationId);
          const plan = planDelegateExecution(txCalls);
          try {
            delegateGasRate = await loadNativeUsdRateForChain(db, p.chainId);
          } catch (rateErr) {
            const rm = rateErr instanceof Error ? rateErr.message : String(rateErr);
            if (rm.includes("native_usd_rate_")) {
              await db
                .update(jobs)
                .set({
                  status: "failed",
                  attempts: job.maxAttempts,
                  lastError: rm,
                  updatedAt: new Date(),
                })
                .where(eq(jobs.id, job.id));
              processed += 1;
              continue;
            }
            throw rateErr;
          }
          const rate = delegateGasRate;
          const estimateUsd = await estimateDelegateRebalanceGasUsd(publicClient, env, {
            delegateAddress,
            onChainDelegationId,
            plan,
            includeRotate: built.endsWithMint,
            rate,
          });
          try {
            assertSufficientCreditForEstimatedGas(usdCreditBalance, estimateUsd);
          } catch (e) {
            if (e instanceof InsufficientCreditForGasError) {
              await notifyInsufficientCreditForGas(env, db, job.userId);
              await db
                .update(jobs)
                .set({
                  status: "failed",
                  attempts: job.maxAttempts,
                  lastError: "insufficient_credit_for_gas",
                  updatedAt: new Date(),
                })
                .where(eq(jobs.id, job.id));
              processed += 1;
              continue;
            }
            throw e;
          }

          const batch = await workerTickDeps.executeDelegateRebalanceBatch(env, {
            chainId: p.chainId,
            delegateAddress,
            onChainDelegationId,
            calls: txCalls,
          });
          batchHashes.push(...batch.txHashes);
          for (let i = 0; i < batch.txHashes.length; i += 1) {
            const hash = batch.txHashes[i]!;
            const receipt = batch.receipts[i];
            if (receipt) {
              delegateGasReceipts.push({ hash, receipt });
              lastReceipt = receipt;
            }
          }
        } else if (walletClient && account) {
          let nonce = Number(
            await publicClient.getTransactionCount({
              address: account.address,
              blockTag: "latest",
            }),
          );
          for (let i = 0; i < txCalls.length; i += 1) {
            const call = txCalls[i]!;
            let feeFields: { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint } = {};
            try {
              feeFields = await workerTickDeps.resolveTxFees(publicClient, env, job.attempts);
            } catch (gasErr) {
              const gm = gasErr instanceof Error ? gasErr.message : String(gasErr);
              if (gm.includes("gas_fee_above_cap")) throw gasErr;
              feeFields = {};
            }
            const hash = await walletClient.sendTransaction({
              account,
              chain,
              to: call.to,
              data: call.data,
              value: call.value,
              nonce,
              ...feeFields,
            });
            const receipt = await publicClient.waitForTransactionReceipt({
              hash,
              pollingInterval: 2_000,
              timeout: 600_000,
            });
            if (receipt.status !== "success") {
              throw new Error(`chain_tx_reverted:${hash}`);
            }
            nonce += 1;
            batchHashes.push(hash);
            lastReceipt = receipt;
          }
        } else {
          throw new Error("wallet_client_unavailable");
        }

        if (built.endsWithMint && lastReceipt) {
          const lastMintTxHash = batchHashes.length > 0 ? batchHashes[batchHashes.length - 1] : undefined;
          let newTok = workerTickDeps.parseMintedNpmTokenIdFromReceipt(p.chainId, lastReceipt);
          if (newTok === null && lastMintTxHash) {
            try {
              newTok = await extractMintedNpmTokenId(
                publicClient,
                p.chainId,
                lastMintTxHash as Hex,
                recipient,
              );
            } catch {
              newTok = null;
            }
          }
          if (newTok === null) {
            throw new Error("rebalance_mint_token_id_unparsed");
          }

          const mintSnap = await workerTickDeps.readPositionSnapshot(publicClient, p.chainId, newTok);
          const mintLiquidityOnChain = BigInt(mintSnap.liquidity);
          if (mintLiquidityOnChain === 0n) {
            throw new Error("rebalance_mint_zero_liquidity");
          }

          mintTokenIdLinked = true;
          await db
            .update(positions)
            .set({ nftTokenId: newTok.toString() })
            .where(eq(positions.id, p.id));
          if (useDelegate && delegationRow) {
            const rot = await workerTickDeps.rotateDelegateTokenId(env, {
              chainId: p.chainId,
              delegateAddress: delegationRow.delegateAddress as `0x${string}`,
              onChainDelegationId: BigInt(delegationRow.onChainDelegationId),
              newTokenId: newTok,
            });
            for (let i = 0; i < rot.txHashes.length; i += 1) {
              const hash = rot.txHashes[i]!;
              const receipt = rot.receipts[i];
              if (receipt) delegateGasReceipts.push({ hash, receipt });
            }
            await db
              .update(positionDelegations)
              .set({ nftTokenId: newTok.toString() })
              .where(eq(positionDelegations.id, delegationRow.id));
          }
          const [pAfterMint] = await db
            .select()
            .from(positions)
            .where(eq(positions.id, p.id))
            .limit(1);
          if (pAfterMint) {
            await workerTickDeps.syncPositionFromChain(db, env, pAfterMint, {
              skipExternalFeeCheck: true,
            });
            const [pSynced] = await db
              .select()
              .from(positions)
              .where(eq(positions.id, p.id))
              .limit(1);
            if (pSynced && pSynced.nftTokenId !== oldNftTokenIdAtStart) {
              const autoRecord =
                pSynced.automation && typeof pSynced.automation === "object"
                  ? (pSynced.automation as Record<string, unknown>)
                  : {};
              const rolled = ensureSegmentRolloverAfterRecoveryMint({
                automation: autoRecord,
                chainId: p.chainId,
                oldNftTokenId: oldNftTokenIdAtStart,
                newNftTokenId: pSynced.nftTokenId,
              });
              if (rolled !== autoRecord) {
                await db
                  .update(positions)
                  .set({ automation: rolled })
                  .where(eq(positions.id, p.id));
              }
              if (
                isRecoveryJob &&
                exitProceeds &&
                isRecoveryMintUnderdeployedForAutomation(
                  pSynced.automation,
                  exitProceeds,
                  mintLiquidityOnChain,
                )
              ) {
                throw new Error("recovery_mint_underdeployed");
              }
            }
          }
        }

        if (built.endsWithMint && !mintTokenIdLinked) {
          throw new Error("rebalance_mint_token_id_unparsed");
        }

        if (useDelegate && delegationRow && delegateGasReceipts.length > 0 && delegateGasRate) {
          await debitRelayerGasFromReceipts(db, {
            userId: job.userId,
            chainId: p.chainId,
            jobId: job.id,
            positionId: p.id,
            receipts: delegateGasReceipts.map(({ hash, receipt }) => ({ hash, receipt })),
            rate: delegateGasRate,
          });
        }

        const prevHashes = saga?.txHashes ?? [];
        const mergedHashes = [...prevHashes, ...batchHashes];

        const finishedExitLiquidityPhase =
          !recoveredTailWithoutExitTxs && initialResolvedStage === "exit";

        if (finishedExitLiquidityPhase) {
          const snapshotEstimate =
            computeExitProceedsFromAutomation(positionAutomation) ?? snapshotExitProceeds;
          let proceedsForSaga = snapshotEstimate;
          const exitSyncSnapshot = syncSnapshotFromPosition(positionAutomation);
          if (exitSyncSnapshot) {
            try {
              const token0 = exitSyncSnapshot.token0 as `0x${string}`;
              const token1 = exitSyncSnapshot.token1 as `0x${string}`;
              const wb = await workerTickDeps.readWalletTokenBalances(
                publicClient,
                token0,
                token1,
                recipient,
              );
              proceedsForSaga =
                resolveExitProceedsForTailStage({
                  snapshotEstimate,
                  wallet: { balance0: wb.balance0, balance1: wb.balance1 },
                  syncSnapshot: exitSyncSnapshot,
                  automation: positionAutomation,
                }) ?? snapshotEstimate;
            } catch {
              /* keep snapshot estimate */
            }
          }
          const sagaProceedsPatch = proceedsForSaga
            ? exitProceedsToSagaStrings(proceedsForSaga)
            : {};
          const recoveryPendingAutomation = stampActiveSegmentExitInterimMetrics(
            markRecoveryPending(positionAutomation ?? {}),
            { chainId: p.chainId },
          );
          await db
            .update(positions)
            .set({ automation: recoveryPendingAutomation })
            .where(eq(positions.id, p.id));
          await db
            .update(jobs)
            .set({
              status: "pending",
              payload: mergeRebalanceSagaPayload(job.payload as Record<string, unknown> | null, {
                stage: "tail",
                txHashes: mergedHashes,
                ...sagaProceedsPatch,
              }),
              runAfter: new Date(),
              lastError: null,
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const [pDone] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, p.id))
          .limit(1);
        const lastTxHash = mergedHashes.length > 0 ? mergedHashes[mergedHashes.length - 1] : undefined;
        await db
          .update(jobs)
          .set({
            status: "completed",
            updatedAt: new Date(),
            lastError: null,
            payload: null,
          })
          .where(eq(jobs.id, job.id));
        if (pDone && job.positionId) {
          await finalizeRebalanceInFlightFlags(db, job.positionId);
          const automationRecord =
            pDone.automation && typeof pDone.automation === "object"
              ? (pDone.automation as Record<string, unknown>)
              : null;
          const recoveryWasPending = automationRecord?.recoveryPending === true;
          const nftUnchanged = pDone.nftTokenId === oldNftTokenIdAtStart;
          const syncAfter = syncSnapshotFromPosition(pDone.automation);
          const stillEmpty = liquidityBigIntFromSyncSnapshot(syncAfter) === 0n;
          let recoveryFailedThisPass = false;
          if (recoveryWasPending && (nftUnchanged || stillEmpty)) {
            const base = automationRecord ?? {};
            const nextAttempts = readRecoveryTailAttempts(base) + 1;
            recoveryFailedThisPass = true;
            if (nextAttempts >= RECOVERY_MAX_TAIL_ATTEMPTS) {
              const abandoned = abandonRecoveryAfterMaxFailures(base, p.chainId);
              await db
                .update(positions)
                .set({
                  status: "closed",
                  automation: abandoned,
                })
                .where(eq(positions.id, job.positionId));
              await notifyRecoveryFailure(env, db, {
                userId: job.userId,
                positionId: job.positionId,
                label: p.label,
                chainId: p.chainId,
                reason: "max_attempts",
                automation: abandoned,
              });
            } else {
              const bumped = incrementRecoveryTailAttempt(
                setRecoveryLastFailureReason(base, "mint_underdeployed"),
              );
              await db
                .update(positions)
                .set({ automation: bumped })
                .where(eq(positions.id, job.positionId));
            }
          } else if (recoveryWasPending) {
            await db
              .update(positions)
              .set({ automation: clearRecoveryPending(automationRecord!) })
              .where(eq(positions.id, job.positionId));
          }
          if (!recoveryFailedThisPass) {
            await notifyRebalanceSuccess(env, db, {
              userId: job.userId,
              label: pDone.label,
              chainId: pDone.chainId,
              nftTokenId: pDone.nftTokenId,
              txHash: lastTxHash,
              automation: pDone.automation,
              closedSegmentNftTokenId: isRecoveryJob ? oldNftTokenIdAtStart : undefined,
            });
          }
        }
        const pauseAfter = await refreshBillingCreditPaused(db, job.userId);
        if (pauseAfter.becamePaused) {
          await notifyInsufficientCredit(env, db, job.userId);
        }
        processed += 1;
      } else if (job.type === "reinvest") {
        if (!job.positionId || !job.userId) {
          throw new Error("reinvest_job_missing_context");
        }
        const [p0] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p0) throw new Error("position_not_found");
        await workerTickDeps.syncPositionFromChain(db, env, p0);
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) throw new Error("position_not_found");

        const usdCreditBalance = await getUsdCreditBalance(db, job.userId);
        if (creditBalanceIsZeroOrNegative(usdCreditBalance)) {
          const pauseRefresh = await refreshBillingCreditPaused(db, job.userId);
          if (pauseRefresh.becamePaused) {
            await notifyInsufficientCredit(env, db, job.userId);
          }
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "insufficient_credit_for_rebalance",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const [w] = await db
          .select()
          .from(wallets)
          .where(and(eq(wallets.userId, job.userId), isNull(wallets.revokedAt)))
          .orderBy(desc(wallets.createdAt))
          .limit(1);
        if (!w || w.mode !== "pk" || !w.encPayload) {
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "pk_wallet_required",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const auto = parseAutoRebalanceSettings(p.automation);
        const syncRecord =
          p.automation && typeof p.automation === "object"
            ? ((p.automation as Record<string, unknown>).syncSnapshot as Record<string, unknown> | undefined)
            : undefined;
        let meta: ReturnType<typeof getTokenMetaForSync> = null;
        if (syncRecord && typeof syncRecord === "object") {
          try {
            meta = getTokenMetaForSync(p.chainId, syncRecord);
          } catch {
            meta = null;
          }
        }
        if (
          !auto.enabled ||
          !auto.reinvest.enabled ||
          !syncRecord ||
          !meta ||
          !shouldTriggerReinvest(
            { autoRebalanceEnabled: auto.enabled, reinvest: auto.reinvest },
            syncRecord,
            meta,
          )
        ) {
          await db
            .update(jobs)
            .set({
              status: "completed",
              updatedAt: new Date(),
              lastError: null,
              payload: null,
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const automationBase =
          p.automation && typeof p.automation === "object"
            ? ({ ...(p.automation as Record<string, unknown>) } as Record<string, unknown>)
            : {};
        await db
          .update(positions)
          .set({ automation: markReinvestInFlight(automationBase) })
          .where(eq(positions.id, p.id));

        const pkHex = workerTickDeps.decryptPrivateKey(w.encPayload, env.PK_ENCRYPTION_KEY) as `0x${string}`;
        const account = workerTickDeps.privateKeyToAccount(pkHex);
        if (account.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
          throw new Error("wallet_mismatch");
        }
        const chain = getChain(p.chainId);
        if (!chain) throw new Error("unsupported_chain");
        const publicClient = workerTickDeps.getPublicClient(p.chainId, env);
        const walletClient = workerTickDeps.getWalletClient(p.chainId, env, pkHex);
        const recipient = w.executorAddress as `0x${string}`;
        const tokenId = BigInt(p.nftTokenId);

        await applyManualActionFee(db, env, {
          userId: job.userId,
          positionId: p.id,
          chainId: p.chainId,
          nftTokenId: p.nftTokenId,
          automation: automationBase,
          operation: "reinvest",
          idempotencyKey: `reinvest:${job.id}`,
        });

        const built = await workerTickDeps.buildReinvestPipelineCalls(publicClient, {
          chainId: p.chainId,
          recipient,
          nftTokenId: tokenId,
          automation: automationBase,
        });
        if (!built || !("calls" in built)) {
          const f = built as { error: string; detail?: string };
          throw new Error(f.detail ? `${f.error}:${f.detail}` : f.error);
        }

        const batchHashes: string[] = [];
        let nonce = Number(
          await publicClient.getTransactionCount({
            address: account.address,
            blockTag: "latest",
          }),
        );
        for (let i = 0; i < built.calls.length; i += 1) {
          const call = built.calls[i]!;
          let feeFields: { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint } = {};
          try {
            feeFields = await workerTickDeps.resolveTxFees(publicClient, env, job.attempts);
          } catch (gasErr) {
            const gm = gasErr instanceof Error ? gasErr.message : String(gasErr);
            if (gm.includes("gas_fee_above_cap")) throw gasErr;
            feeFields = {};
          }
          const hash = await walletClient.sendTransaction({
            account,
            chain,
            to: call.to,
            data: call.data,
            value: call.value,
            nonce,
            ...feeFields,
          });
          const receipt = await publicClient.waitForTransactionReceipt({
            hash,
            pollingInterval: 2_000,
            timeout: 600_000,
          });
          if (receipt.status !== "success") {
            throw new Error(`chain_tx_reverted:${hash}`);
          }
          nonce += 1;
          batchHashes.push(hash);
        }

        const [pAfter] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, p.id))
          .limit(1);
        if (pAfter) {
          await workerTickDeps.syncPositionFromChain(db, env, pAfter, { skipExternalFeeCheck: true });
        }

        await db
          .update(jobs)
          .set({
            status: "completed",
            updatedAt: new Date(),
            lastError: null,
            payload: null,
          })
          .where(eq(jobs.id, job.id));
        if (job.positionId) {
          await finalizeReinvestInFlightFlags(db, job.positionId);
        }
        processed += 1;
      } else {
        await db
          .update(jobs)
          .set({
            status: "pending",
            attempts: job.attempts + 1,
            lastError: "unsupported job type in MVP stub",
            updatedAt: new Date(),
            runAfter: computeRunAfterFromBackoff(env, job.attempts + 1, "retryable_unknown"),
          })
          .where(eq(jobs.id, job.id));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (job.type === "rebalance" && job.positionId && msg.includes("rebalance_mint_below_deposit_threshold")) {
        await handleRebalanceMintBelowThreshold(db, env, job);
      } else if (isFatalWorkerMessage(msg)) {
        await db
          .update(jobs)
          .set({
            status: "failed",
            attempts: job.maxAttempts,
            lastError: msg,
            updatedAt: new Date(),
          })
          .where(eq(jobs.id, job.id));
        if (job.type === "rebalance" && job.positionId) {
          await finalizeRebalanceInFlightFlags(db, job.positionId);
        }
        if (job.type === "reinvest" && job.positionId) {
          await finalizeReinvestInFlightFlags(db, job.positionId);
        }
      } else {
        const kind = classifyWorkerError(msg);
        const runAfter = computeRunAfterFromBackoff(env, job.attempts + 1, kind);
        const payloadUpdate =
          job.type === "rebalance"
            ? mergeRebalanceSagaPayload(job.payload as Record<string, unknown> | null, {
                lastErrorCode: kind,
              })
            : undefined;
        const terminal = job.attempts + 1 >= job.maxAttempts;
        await db
          .update(jobs)
          .set({
            status: terminal ? "dead" : "pending",
            attempts: job.attempts + 1,
            lastError: msg,
            updatedAt: new Date(),
            runAfter,
            ...(payloadUpdate !== undefined ? { payload: payloadUpdate } : {}),
          })
          .where(eq(jobs.id, job.id));
        if (terminal && job.type === "rebalance" && job.positionId) {
          await finalizeRebalanceInFlightFlags(db, job.positionId);
          const [pDead] = await db
            .select()
            .from(positions)
            .where(eq(positions.id, job.positionId))
            .limit(1);
          if (pDead) {
            const deadAutomation =
              pDead.automation && typeof pDead.automation === "object"
                ? (pDead.automation as Record<string, unknown>)
                : null;
            if (deadAutomation?.recoveryPending === true) {
              const deadSync =
                deadAutomation.syncSnapshot && typeof deadAutomation.syncSnapshot === "object"
                  ? (deadAutomation.syncSnapshot as Record<string, unknown>)
                  : null;
              const recoveryWallet = await fetchRecoveryWalletBalances(db, env, {
                userId: pDead.userId,
                chainId: pDead.chainId,
                syncSnapshot: deadSync,
              });
              await enqueueRebalanceRecoveryIfNeeded(db, {
                positionId: pDead.id,
                userId: pDead.userId,
                status: pDead.status,
                chainId: pDead.chainId,
                automation: deadAutomation,
                wallet: recoveryWallet,
              });
            }
          }
        }
        if (terminal && job.type === "reinvest" && job.positionId) {
          await finalizeReinvestInFlightFlags(db, job.positionId);
        }
      }
    }
  }

  return processed;
}

/**
 * One cron or poll pass:
 * - Phase 0: enqueue pending `sync` jobs for active positions with auto-rebalance enabled (deduped).
 * - Phase 1: claim and run up to JOB_BATCH_LIMIT pending jobs (sync reads chain; may enqueue rebalance).
 * - Phase 2: second batch so rebalance jobs created in phase 1 can run in the same tick without waiting for the next cron.
 */
export async function runWorkerTick(
  db: Db,
  env: Env,
  options?: RunWorkerTickOptions,
): Promise<{ processed: number }> {
  await processSubscriptionRenewals(db, env);
  const chainIdsForRates = await collectChainIdsForRateRefresh(db);
  if (chainIdsForRates.length > 0) {
    await refreshNativeUsdRates(db, env, chainIdsForRates);
  }
  if (!options?.skipEnqueueAutoRebalanceSyncJobs) {
    await enqueueAutoRebalanceSyncJobs(db);
  }
  const a = await processOnePendingBatch(db, env);
  const b = options?.skipRebalanceSecondBatch
    ? 0
    : await processOnePendingBatch(db, env, { rebalanceOnly: true });
  return { processed: a + b };
}

/** Walk SQL chunks and collect bound parameter values (for test doubles / introspection). */
export function collectParamValuesFromSqlCondition(cond: unknown): unknown[] {
  if (!cond || typeof cond !== "object") return [];
  const sqlObj =
    "getSQL" in cond && typeof (cond as { getSQL: () => SQL }).getSQL === "function"
      ? (cond as { getSQL: () => SQL }).getSQL()
      : (cond as SQL);
  if (!sqlObj || typeof sqlObj !== "object" || !("queryChunks" in sqlObj)) return [];
  const acc: unknown[] = [];
  const isParamLike = (ch: unknown): ch is { value: unknown } =>
    !!ch &&
    typeof ch === "object" &&
    "value" in ch &&
    "encoder" in ch &&
    !("queryChunks" in (ch as object));
  const walk = (chunks: unknown[]) => {
    for (const ch of chunks) {
      if (isParamLike(ch)) {
        acc.push(ch.value);
      }
      if (ch && typeof ch === "object" && "queryChunks" in (ch as object)) {
        walk((ch as SQL).queryChunks);
      }
    }
  };
  walk(sqlObj.queryChunks);
  return acc;
}
