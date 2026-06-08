import { and, eq, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { jobs, positions } from "../../db/schema.js";
import {
  isAutoRebalanceConfigValid,
  parseAutoRebalanceSettings,
  parseSyncSnapshot,
  shouldTriggerAutoRebalance,
  computeAutoRebalanceTickRange,
  type AutoRebalanceSettings,
} from "../uniswap/autoRebalance.js";
import { syncAmountsFromRecord } from "@arus/domain";
import {
  isRecoveryWalletBalanceLagging,
  liquidityBigIntFromSyncSnapshot,
  resolveRecoveryWalletMintBudget,
} from "../uniswap/rebalanceCalls.js";
import {
  stampSegmentCloseFromAutomation,
  stampActiveSegmentExitInterimMetrics,
  closeActiveSegmentForRecoveryAbandon,
  parseChain,
} from "../positionPerformanceService.js";
import {
  clearRebalanceInFlight,
  hasPendingRebalanceJob,
  isRebalanceInFlightAutomation,
  markRebalanceInFlight,
} from "./rebalanceInFlight.js";
import {
  computeExitProceedsFromAutomation,
  exitProceedsToSagaStrings,
  mergeRebalanceSagaPayload,
} from "../../worker/rebalanceSaga.js";
import type { RebalanceSagaV1 } from "../../worker/rebalanceSaga.js";

export type RecoveryFailureReason =
  | "insufficient_wallet"
  | "wallet_balance_lagging"
  | "mint_underdeployed"
  | "job_dead"
  | "user_stopped"
  | "max_attempts";

export type RecoveryPreflightResult =
  | { ok: true }
  | { ok: false; reason: RecoveryFailureReason; transient?: boolean };

export function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  if (!automation || typeof automation !== "object") return null;
  const sync = (automation as Record<string, unknown>).syncSnapshot;
  return sync && typeof sync === "object" ? (sync as Record<string, unknown>) : null;
}

export function isRecoveryAbandoned(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return Boolean((automation as Record<string, unknown>).recoveryAbandonedAt);
}

/** User hid chain history from the UI; position row may stay active/closed on-chain. */
export function isChainHistoryHiddenByUser(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  return Boolean((automation as Record<string, unknown>).recoveryArchivedAt);
}

/** @deprecated Use isRecoveryAbandoned or isChainHistoryHiddenByUser */
export function isRecoveryAbandonedOrArchived(automation: unknown): boolean {
  return isRecoveryAbandoned(automation) || isChainHistoryHiddenByUser(automation);
}

/** Position row excluded from automation, discover protection, and sync enqueue. */
export function isPositionLifecycleTerminated(
  status: string,
  automation: unknown,
): boolean {
  const st = status.trim().toLowerCase();
  if (st === "archived") return true;
  return isRecoveryAbandoned(automation);
}

export function activeSegmentHasCloseSyncSnapshot(automation: Record<string, unknown>): boolean {
  const active = parseChain(automation.positionChain)?.segments.find((s) => s.endedAt === null);
  return Boolean(active?.closeSyncSnapshot);
}

export function readRecoveryLastFailureReason(
  automation: unknown,
): RecoveryFailureReason | null {
  if (!automation || typeof automation !== "object") return null;
  const v = (automation as Record<string, unknown>).recoveryLastFailureReason;
  if (
    v === "insufficient_wallet" ||
    v === "wallet_balance_lagging" ||
    v === "mint_underdeployed" ||
    v === "job_dead" ||
    v === "user_stopped" ||
    v === "max_attempts"
  ) {
    return v;
  }
  return null;
}

export function readRecoveryTailAttempts(automation: Record<string, unknown>): number {
  const v =
    automation.recoveryTailAttempts ?? automation.recoveryFailedAttempts;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.trunc(v);
  return 0;
}

export function markRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  return { ...automation, recoveryPending: true };
}

export function clearRecoveryPending(automation: Record<string, unknown>): Record<string, unknown> {
  const next = { ...automation };
  delete next.recoveryPending;
  delete next.recoveryTailAttempts;
  delete next.recoveryFailedAttempts;
  delete next.recoveryLastFailureReason;
  return next;
}

/** Max completed recovery tail cycles that still leave NFT empty before auto-abandon. */
export const RECOVERY_MAX_TAIL_ATTEMPTS = 3;

/** @deprecated Use RECOVERY_MAX_TAIL_ATTEMPTS */
export const RECOVERY_MAX_TAIL_FAILURES = RECOVERY_MAX_TAIL_ATTEMPTS;

export function setRecoveryLastFailureReason(
  automation: Record<string, unknown>,
  reason: RecoveryFailureReason,
): Record<string, unknown> {
  return { ...automation, recoveryLastFailureReason: reason };
}

export function incrementRecoveryTailAttempt(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const prev = readRecoveryTailAttempts(automation);
  const next: Record<string, unknown> = {
    ...markRecoveryPending(automation),
    recoveryTailAttempts: prev + 1,
  };
  delete next.recoveryFailedAttempts;
  return next;
}

/** @deprecated Use incrementRecoveryTailAttempt */
export function incrementRecoveryFailure(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  return incrementRecoveryTailAttempt(automation);
}

export function markAutomationAfterManualClose(
  automation: Record<string, unknown>,
  reason: RecoveryFailureReason = "user_stopped",
): Record<string, unknown> {
  const now = new Date().toISOString();
  let next = clearRecoveryPending(automation);
  next = clearRebalanceInFlight(next);
  const ar = next.autoRebalance;
  if (ar && typeof ar === "object") {
    next = {
      ...next,
      autoRebalance: { ...(ar as Record<string, unknown>), enabled: false },
    };
  }
  return { ...next, recoveryAbandonedAt: now, recoveryLastFailureReason: reason };
}

export function abandonRecoveryAfterMaxFailures(
  automation: Record<string, unknown>,
  chainId: number,
): Record<string, unknown> {
  const now = new Date().toISOString();
  let next = markAutomationAfterManualClose(automation, "max_attempts");
  next = closeActiveSegmentForRecoveryAbandon(next, chainId);
  return { ...next, recoveryAbandonedAt: now };
}

export function shouldNotifyRecoveryFailure(automation: Record<string, unknown>): boolean {
  return !automation.recoveryNotifiedAt;
}

export function markRecoveryNotified(automation: Record<string, unknown>): Record<string, unknown> {
  return { ...automation, recoveryNotifiedAt: new Date().toISOString() };
}

/**
 * Assess whether tail mint can proceed. Without wallet, only checks frozen exit proceeds.
 * With wallet, detects empty wallet and settlement lag.
 */
export function assessRecoveryTailPreflight(params: {
  automation: Record<string, unknown>;
  syncSnapshot: Record<string, unknown> | null;
  wallet?: { balance0: bigint; balance1: bigint };
}): RecoveryPreflightResult {
  const syncRecord = params.syncSnapshot;
  if (syncRecord && liquidityBigIntFromSyncSnapshot(syncRecord) > 0n) {
    return { ok: true };
  }

  const proceeds = computeExitProceedsFromAutomation(params.automation);
  if (!proceeds || (proceeds.amount0 <= 0n && proceeds.amount1 <= 0n)) {
    return { ok: false, reason: "insufficient_wallet" };
  }

  if (!params.wallet) {
    return { ok: true };
  }

  if (params.wallet.balance0 <= 0n && params.wallet.balance1 <= 0n) {
    return { ok: false, reason: "insufficient_wallet" };
  }

  if (!syncRecord) {
    return { ok: true };
  }

  const syncLike = parseSyncSnapshot({ syncSnapshot: syncRecord });
  const auto = parseAutoRebalanceSettings(params.automation);
  const tickRange = computeAutoRebalanceTickRange(syncLike, auto);
  const sqrtRaw = syncRecord.sqrtPriceX96;
  let sqrtP: bigint | null = null;
  if (typeof sqrtRaw === "bigint") sqrtP = sqrtRaw;
  else if (typeof sqrtRaw === "string" && sqrtRaw.trim().length > 0) {
    try {
      sqrtP = BigInt(sqrtRaw.trim());
    } catch {
      sqrtP = null;
    }
  }

  if (!tickRange || sqrtP === null) {
    return { ok: true };
  }

  if (
    isRecoveryWalletBalanceLagging(
      proceeds,
      params.wallet,
      sqrtP,
      tickRange.tickLower,
      tickRange.tickUpper,
    )
  ) {
    return { ok: false, reason: "wallet_balance_lagging", transient: true };
  }

  const budget = resolveRecoveryWalletMintBudget(
    proceeds,
    params.wallet,
    sqrtP,
    tickRange.tickLower,
    tickRange.tickUpper,
  );
  if (budget.total0 <= 0n && budget.total1 <= 0n) {
    return { ok: false, reason: "insufficient_wallet" };
  }

  return { ok: true };
}

/**
 * Discover may reactivate closed/inactive rows only while mid-rebalance recovery is active.
 */
export function shouldDiscoverReopenClosedRow(
  status: string,
  automation: unknown,
): boolean {
  if (isPositionLifecycleTerminated(status, automation)) return false;
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRebalanceInFlightAutomation(automation)) return true;
  if (record.recoveryPending === true) return true;
  return false;
}

/** Reopen a closed row when the executor still owns the NFT and it holds on-chain liquidity. */
export function shouldDiscoverReopenClosedRowWithOnchainLiquidity(
  status: string,
  _automation: unknown,
  onchainLiquidity: bigint,
): boolean {
  return shouldDiscoverSurfaceOwnedFundedNft(status, {
    liquidity: onchainLiquidity,
    owed0: 0n,
    owed1: 0n,
  });
}

export function onchainPositionHasFundedValue(params: {
  liquidity: bigint;
  owed0: bigint;
  owed1: bigint;
}): boolean {
  return params.liquidity > 0n || params.owed0 > 0n || params.owed1 > 0n;
}

export function onchainValueFromSnapshot(snap: {
  liquidity: string;
  uncollectedFees0?: string;
  uncollectedFees1?: string;
  tokensOwed0?: string;
  tokensOwed1?: string;
}): { liquidity: bigint; owed0: bigint; owed1: bigint } {
  try {
    const liquidity = BigInt(snap.liquidity);
    const owed0 = BigInt(snap.uncollectedFees0 ?? snap.tokensOwed0 ?? "0");
    const owed1 = BigInt(snap.uncollectedFees1 ?? snap.tokensOwed1 ?? "0");
    return { liquidity, owed0, owed1 };
  } catch {
    return { liquidity: 0n, owed0: 0n, owed1: 0n };
  }
}

export function snapshotHasFundedOnchainValue(snap: {
  liquidity: string;
  uncollectedFees0?: string;
  uncollectedFees1?: string;
  tokensOwed0?: string;
  tokensOwed1?: string;
}): boolean {
  return onchainPositionHasFundedValue(onchainValueFromSnapshot(snap));
}

/** Funded NPM NFT still owned by the executor — row may need reactivation from closed/archived. */
export function shouldDiscoverSurfaceOwnedFundedNft(
  status: string,
  onchain: { liquidity: bigint; owed0: bigint; owed1: bigint },
): boolean {
  if (!onchainPositionHasFundedValue(onchain)) return false;
  const st = status.trim().toLowerCase();
  return st === "archived" || st === "closed" || st === "inactive";
}

/** Whether discover should unhide/reactivate an existing DB row for an owned funded NFT. */
export function shouldDiscoverSurfaceOwnedFundedNftRow(
  status: string,
  automation: unknown,
  onchain: { liquidity: bigint; owed0: bigint; owed1: bigint },
): boolean {
  // Executor-owned NPM with pool liquidity or fees must always become listable.
  if (onchainPositionHasFundedValue(onchain)) return true;
  if (!shouldIncludePositionInList(automation, status)) {
    const st = status.trim().toLowerCase();
    if (st === "active") return true;
    if (shouldDiscoverReopenClosedRow(st, automation)) return true;
    return false;
  }
  const st = status.trim().toLowerCase();
  if (st === "archived" || st === "closed" || st === "inactive") {
    return shouldDiscoverReopenClosedRow(st, automation);
  }
  return false;
}

export function automationAfterDiscoverSurfaceOwnedFundedNft(
  automation: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...automation };
  delete next.recoveryAbandonedAt;
  delete next.recoveryLastFailureReason;
  delete next.recoveryArchivedAt;
  return next;
}

/**
 * Whether automatic recovery / worker tail mint should run for this row.
 * Closed rows recover only when explicitly flagged (mid-rebalance or user retry).
 */
export function isRecoveryEligible(
  automation: Record<string, unknown>,
  status: string,
  syncSnapshot?: Record<string, unknown> | null,
): boolean {
  if (isRecoveryAbandoned(automation)) return false;
  const auto = parseAutoRebalanceSettings(automation);
  if (!isAutoRebalanceConfigValid(auto)) return false;

  if (isRebalanceInFlightAutomation(automation)) return true;
  if (automation.recoveryPending === true) return true;

  const st = status.trim().toLowerCase();
  if (st === "closed" || st === "archived") return false;

  const sync = syncSnapshot ?? syncSnapshotFromAutomation(automation);
  if (liquidityBigIntFromSyncSnapshot(sync) !== 0n) return false;

  return activeSegmentHasCloseSyncSnapshot(automation);
}

/** Closed row whose sync snapshot still shows pool liquidity (needs on-chain refresh). */
export function closedRowShowsStaleLiquidity(automation: unknown, status: string): boolean {
  const st = status.trim().toLowerCase();
  if (st !== "closed") return false;
  if (isRecoveryAbandoned(automation)) return false;
  return liquidityBigIntFromSyncSnapshot(syncSnapshotFromAutomation(automation)) > 0n;
}

/** Whether a closed row should receive periodic auto-rebalance sync jobs. */
export function shouldEnqueueClosedPositionForSync(
  automation: unknown,
  status: string,
): boolean {
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRecoveryAbandoned(record)) return false;
  if (closedRowShowsStaleLiquidity(record, status)) return true;
  if (!parseAutoRebalanceSettings(record).enabled) return false;
  if (isRebalanceInFlightAutomation(record)) return true;
  return record.recoveryPending === true;
}

export function needsRebalanceRecovery(params: {
  auto: AutoRebalanceSettings;
  automation: Record<string, unknown>;
  syncSnapshot: Record<string, unknown> | null;
  positionStatus: string;
  hasPendingRebalanceJob: boolean;
}): boolean {
  if (params.hasPendingRebalanceJob) return false;
  return isRecoveryEligible(params.automation, params.positionStatus, params.syncSnapshot);
}

/** Manual retry or UI "Start recovery" when preflight passes (wallet optional). */
export function isRecoveryActionable(params: {
  automation: unknown;
  status: string;
  hasPendingRebalanceJob: boolean;
  wallet?: { balance0: bigint; balance1: bigint };
}): boolean {
  if (params.hasPendingRebalanceJob) return false;
  const automationRecord =
    params.automation && typeof params.automation === "object"
      ? (params.automation as Record<string, unknown>)
      : {};
  if (isRecoveryAbandoned(automationRecord)) return false;
  const auto = parseAutoRebalanceSettings(automationRecord);
  if (!isAutoRebalanceConfigValid(auto)) return false;

  const midRebalance =
    automationRecord.recoveryPending === true ||
    isRebalanceInFlightAutomation(automationRecord) ||
    activeSegmentHasCloseSyncSnapshot(automationRecord);

  const st = params.status.trim().toLowerCase();
  const statusOk =
    st !== "archived" &&
    (st !== "closed" ||
      automationRecord.recoveryPending === true ||
      isRebalanceInFlightAutomation(automationRecord));

  if (!statusOk || !midRebalance) return false;

  const preflight = assessRecoveryTailPreflight({
    automation: automationRecord,
    syncSnapshot: syncSnapshotFromAutomation(automationRecord),
    wallet: params.wallet,
  });
  return preflight.ok;
}

/**
 * Only fresh exit-stage auto jobs with no on-chain progress may be cancelled when the trigger zone is gone.
 */
export function shouldCancelStaleAutoRebalanceJob(params: {
  saga: RebalanceSagaV1 | null;
  syncSnapshot: Record<string, unknown> | null;
  auto: AutoRebalanceSettings;
}): boolean {
  if (params.saga?.stage === "tail") return false;
  if (params.saga?.txHashes?.length) return false;
  if (params.syncSnapshot && liquidityBigIntFromSyncSnapshot(params.syncSnapshot) === 0n) {
    return false;
  }
  return !shouldTriggerAutoRebalance(params.auto, parseSyncSnapshot({ syncSnapshot: params.syncSnapshot }));
}

/** Freeze pre-exit snapshot only while liquidity remains or a prior snapshot exists. */
export function stampRecoveryCloseSnapshotIfNeeded(
  automation: Record<string, unknown>,
  chainId: number,
  syncRecord: Record<string, unknown> | null,
): Record<string, unknown> {
  const stillOpenOnChain = liquidityBigIntFromSyncSnapshot(syncRecord) > 0n;
  const activeSegment = parseChain(automation.positionChain)?.segments.find((s) => s.endedAt === null);
  if (stillOpenOnChain || activeSegment?.closeSyncSnapshot) {
    return stampSegmentCloseFromAutomation(automation, chainId) ?? automation;
  }
  return automation;
}

/** Stamp interim exit metrics only when the frozen snapshot still has principal. */
export function stampRecoveryInterimMetricsIfNeeded(
  automation: Record<string, unknown>,
  chainId: number,
): Record<string, unknown> {
  const active = parseChain(automation.positionChain)?.segments.find((s) => s.endedAt === null);
  if (!active?.closeSyncSnapshot) return automation;
  const closeSync = syncAmountsFromRecord(active.closeSyncSnapshot);
  if (closeSync.amount0 === 0n && closeSync.amount1 === 0n) return automation;
  return stampActiveSegmentExitInterimMetrics(automation, { chainId });
}

export async function enqueueRebalanceRecoveryIfNeeded(
  db: Db,
  params: {
    positionId: string;
    userId: string;
    status: string;
    chainId: number;
    automation: Record<string, unknown> | null;
    wallet?: { balance0: bigint; balance1: bigint };
  },
): Promise<boolean> {
  const automationRecord = params.automation ?? {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  const syncRecord = syncSnapshotFromAutomation(automationRecord);
  const pendingJob = await hasPendingRebalanceJob(db, params.positionId);

  const statusLower = params.status.trim().toLowerCase();
  if (
    statusLower === "closed" &&
    automationRecord.recoveryPending !== true &&
    !isRebalanceInFlightAutomation(automationRecord)
  ) {
    return false;
  }

  if (
    !needsRebalanceRecovery({
      auto,
      automation: automationRecord,
      syncSnapshot: syncRecord,
      positionStatus: params.status,
      hasPendingRebalanceJob: pendingJob,
    })
  ) {
    return false;
  }

  const preflight = assessRecoveryTailPreflight({
    automation: automationRecord,
    syncSnapshot: syncRecord,
    wallet: params.wallet,
  });
  if (!preflight.ok && !preflight.transient) {
    await db
      .update(positions)
      .set({
        automation: setRecoveryLastFailureReason(automationRecord, preflight.reason),
      })
      .where(eq(positions.id, params.positionId));
    return false;
  }

  let nextAutomation = stampRecoveryCloseSnapshotIfNeeded(
    automationRecord,
    params.chainId,
    syncRecord,
  );
  nextAutomation = markRebalanceInFlight(nextAutomation, "rebalance");
  nextAutomation = markRecoveryPending(nextAutomation);
  nextAutomation = stampRecoveryInterimMetricsIfNeeded(nextAutomation, params.chainId);

  if (statusLower === "closed") {
    await db
      .update(positions)
      .set({ status: "active", automation: nextAutomation })
      .where(eq(positions.id, params.positionId));
  } else {
    await db
      .update(positions)
      .set({ automation: nextAutomation })
      .where(eq(positions.id, params.positionId));
  }

  const existing = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, "rebalance"),
        eq(jobs.positionId, params.positionId),
        or(eq(jobs.status, "pending"), eq(jobs.status, "running")),
      ),
    )
    .limit(1);
  if (existing[0]) return true;

  const stillOpenOnChain = liquidityBigIntFromSyncSnapshot(syncRecord) > 0n;
  const exitProceeds = stillOpenOnChain
    ? null
    : computeExitProceedsFromAutomation(nextAutomation);
  const payload = mergeRebalanceSagaPayload(
    { source: "recovery" },
    stillOpenOnChain
      ? { stage: "exit" }
      : { stage: "tail", ...(exitProceeds ? exitProceedsToSagaStrings(exitProceeds) : {}) },
  );
  await db.insert(jobs).values({
    type: "rebalance",
    positionId: params.positionId,
    userId: params.userId,
    status: "pending",
    runAfter: new Date(),
    payload,
  });
  return true;
}

export function positionHasAutoRebalanceEnabled(automation: unknown): boolean {
  return parseAutoRebalanceSettings(automation).enabled;
}

/** Discover must not close rows that are expected to be recreated by auto-rebalance recovery. */
export function isDiscoverProtectedOrphan(
  row: { status: string; automation: unknown; nftTokenId: string },
  ownedTokenIds: ReadonlySet<string>,
): boolean {
  if (isPositionLifecycleTerminated(row.status, row.automation)) return false;
  const automationRecord =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : {};
  const auto = parseAutoRebalanceSettings(automationRecord);
  const syncRecord = syncSnapshotFromAutomation(automationRecord);
  if (
    needsRebalanceRecovery({
      auto,
      automation: automationRecord,
      syncSnapshot: syncRecord,
      positionStatus: row.status,
      hasPendingRebalanceJob: false,
    })
  ) {
    return true;
  }
  const status = row.status.trim().toLowerCase();
  if (
    status !== "closed" &&
    isAutoRebalanceConfigValid(auto) &&
    !ownedTokenIds.has(row.nftTokenId)
  ) {
    return true;
  }
  return false;
}

/** Worker/UI: recovery actively running. */
export function isPositionRecovering(params: {
  automation: unknown;
  status: string;
  rebalanceInFlight: boolean;
  hasPendingRebalanceJob: boolean;
}): boolean {
  if (isPositionLifecycleTerminated(params.status, params.automation)) return false;
  if (params.rebalanceInFlight || params.hasPendingRebalanceJob) return true;
  if (!params.automation || typeof params.automation !== "object") return false;
  return (params.automation as Record<string, unknown>).recoveryPending === true;
}

/** Clear stale pool amounts after the NFT is burned or no longer readable on-chain. */
export function stampZeroLiquiditySyncSnapshot(
  automation: Record<string, unknown>,
  prevSync: Record<string, unknown> | null,
): Record<string, unknown> {
  const now = new Date().toISOString();
  const base =
    prevSync && typeof prevSync === "object"
      ? { ...prevSync }
      : ({} as Record<string, unknown>);
  return {
    ...automation,
    syncSnapshot: {
      ...base,
      syncedAt: now,
      liquidity: "0",
      amount0: "0",
      amount1: "0",
      tokensOwed0: "0",
      tokensOwed1: "0",
      uncollectedFees0: "0",
      uncollectedFees1: "0",
    },
  };
}

function owedBigIntFromSync(sync: Record<string, unknown> | null): bigint {
  if (!sync) return 0n;
  try {
    const fee0 = sync.uncollectedFees0 ?? sync.tokensOwed0;
    const fee1 = sync.uncollectedFees1 ?? sync.tokensOwed1;
    const a0 = fee0 !== undefined && fee0 !== null ? BigInt(String(fee0)) : 0n;
    const a1 = fee1 !== undefined && fee1 !== null ? BigInt(String(fee1)) : 0n;
    return a0 + a1;
  } catch {
    return 0n;
  }
}

/** True when the last sync shows pool liquidity or tokens still owed on the NFT. */
export function positionRowHasListableOnChainValue(automation: unknown): boolean {
  const sync = syncSnapshotFromAutomation(automation);
  if (!sync) return false;
  if (liquidityBigIntFromSyncSnapshot(sync) > 0n) return true;
  return owedBigIntFromSync(sync) > 0n;
}

/** Whether a position row should appear in GET /positions (aligned with chain after sync). */
export function shouldIncludePositionInList(
  automation: unknown,
  status: string,
): boolean {
  const st = status.trim().toLowerCase();
  if (st === "archived") return false;
  if (!automation || typeof automation !== "object") return st !== "closed";
  const record = automation as Record<string, unknown>;
  // Funded snapshot always listable — matches Uniswap open-position parity.
  if (positionRowHasListableOnChainValue(automation)) return true;
  if (isRebalanceInFlightAutomation(automation)) return true;
  if (record.recoveryPending === true) return true;
  if (st === "active") return true;
  if (isRecoveryAbandoned(automation)) return false;
  if (isChainHistoryHiddenByUser(automation)) return false;
  if (st === "closed" || st === "inactive") return true;
  const sync = syncSnapshotFromAutomation(automation);
  if (!sync) return true;
  return false;
}

/**
 * Live positions list is chain-first: only NPM NFTs the executor still owns, plus
 * in-flight recovery rows. Burned/transferred NFTs stay in DB for History only.
 */
export function shouldIncludePositionInLiveList(
  automation: unknown,
  status: string,
  nftTokenId: string,
  ownedNftTokenIds: ReadonlySet<string> | null,
): boolean {
  if (!shouldIncludePositionInList(automation, status)) return false;
  if (ownedNftTokenIds === null) return true;
  if (ownedNftTokenIds.has(nftTokenId)) return true;
  if (!automation || typeof automation !== "object") return false;
  const record = automation as Record<string, unknown>;
  if (isRebalanceInFlightAutomation(automation)) return true;
  if (record.recoveryPending === true) return true;
  return false;
}

/** @deprecated Use shouldIncludePositionInList */
export function shouldIncludeClosedPositionInList(
  automation: unknown,
  status: string,
): boolean {
  return shouldIncludePositionInList(automation, status);
}

export function buildPositionRecoveryMeta(params: {
  automation: unknown;
  status: string;
  rebalanceInFlight: boolean;
}): {
  recovering: boolean;
  recoveryActionable: boolean;
  recoveryLastFailureReason: RecoveryFailureReason | null;
  nftTrackingDrift: boolean;
  nftTrackingDriftReason: string | null;
} {
  const automationRecord =
    params.automation && typeof params.automation === "object"
      ? (params.automation as Record<string, unknown>)
      : {};
  return {
    recovering: isPositionRecovering({
      automation: params.automation,
      status: params.status,
      rebalanceInFlight: params.rebalanceInFlight,
      hasPendingRebalanceJob: params.rebalanceInFlight,
    }),
    recoveryActionable: isRecoveryActionable({
      automation: params.automation,
      status: params.status,
      hasPendingRebalanceJob: params.rebalanceInFlight,
    }),
    recoveryLastFailureReason: readRecoveryLastFailureReason(automationRecord),
    nftTrackingDrift: Boolean(automationRecord.nftTrackingDriftAt),
    nftTrackingDriftReason:
      typeof automationRecord.nftTrackingDriftReason === "string"
        ? automationRecord.nftTrackingDriftReason
        : null,
  };
}

export { clearRebalanceInFlight };
