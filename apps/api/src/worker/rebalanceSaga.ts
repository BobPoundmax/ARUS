import type { WorkerRetryErrorKind } from "./jobRetry.js";
import { computeRebalanceMintDesiredAmounts } from "../services/uniswap/autoRebalance.js";
import { parseChain } from "../services/positionPerformanceService.js";

export const REBALANCE_SAGA_VERSION = 1 as const;

export type RebalanceSagaStage = "exit" | "tail";

export type RebalanceSagaV1 = {
  version: typeof REBALANCE_SAGA_VERSION;
  stage: RebalanceSagaStage;
  txHashes?: string[];
  planEpoch?: string;
  lastErrorCode?: WorkerRetryErrorKind;
  /** Principal + fees expected from exit (decimal strings for JSON payload). */
  exitProceeds0?: string;
  exitProceeds1?: string;
};

export type ExitProceeds = {
  amount0: bigint;
  amount1: bigint;
};

function parseBigIntString(value: unknown): bigint | undefined {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  try {
    return BigInt(value.trim());
  } catch {
    return undefined;
  }
}

function activeSegmentCloseSyncSnapshot(
  automation: Record<string, unknown>,
): Record<string, unknown> | null {
  const chain = parseChain(automation.positionChain);
  if (!chain) return null;
  const active = chain.segments.find((s) => s.endedAt === null);
  return active?.closeSyncSnapshot ?? null;
}

export function computeExitProceedsFromAutomation(automation: unknown): ExitProceeds | null {
  const automationObj =
    automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  const syncSnapshot =
    automationObj?.syncSnapshot && typeof automationObj.syncSnapshot === "object"
      ? (automationObj.syncSnapshot as Record<string, unknown>)
      : null;
  if (!syncSnapshot) return null;
  const amounts = computeRebalanceMintDesiredAmounts(syncSnapshot);
  if (amounts.amount0Desired <= 0n && amounts.amount1Desired <= 0n && automationObj) {
    const closeSyncSnapshot = activeSegmentCloseSyncSnapshot(automationObj);
    if (closeSyncSnapshot) {
      const fromClose = computeRebalanceMintDesiredAmounts(closeSyncSnapshot);
      if (fromClose.amount0Desired > 0n || fromClose.amount1Desired > 0n) {
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "d2f0b0" },
          body: JSON.stringify({
            sessionId: "d2f0b0",
            location: "rebalanceSaga.ts:computeExitProceedsFromAutomation",
            message: "exit_proceeds_from_close_sync_snapshot",
            data: {
              amount0: fromClose.amount0Desired.toString(),
              amount1: fromClose.amount1Desired.toString(),
            },
            hypothesisId: "H5",
            runId: "post-fix",
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        return { amount0: fromClose.amount0Desired, amount1: fromClose.amount1Desired };
      }
    }
  }
  return { amount0: amounts.amount0Desired, amount1: amounts.amount1Desired };
}

export function exitProceedsFromSaga(saga: RebalanceSagaV1 | null): ExitProceeds | null {
  if (!saga) return null;
  const amount0 = parseBigIntString(saga.exitProceeds0);
  const amount1 = parseBigIntString(saga.exitProceeds1);
  if (amount0 === undefined || amount1 === undefined) return null;
  return { amount0, amount1 };
}

export function exitProceedsToSagaStrings(proceeds: ExitProceeds): {
  exitProceeds0: string;
  exitProceeds1: string;
} {
  return {
    exitProceeds0: proceeds.amount0.toString(),
    exitProceeds1: proceeds.amount1.toString(),
  };
}

export function parseRebalanceSaga(payload: unknown): RebalanceSagaV1 | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, unknown>;
  const raw = root.rebalanceSaga;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== REBALANCE_SAGA_VERSION) return null;
  if (o.stage !== "exit" && o.stage !== "tail") return null;
  const txHashes =
    Array.isArray(o.txHashes) && o.txHashes.every((x) => typeof x === "string")
      ? (o.txHashes as string[])
      : undefined;
  return {
    version: REBALANCE_SAGA_VERSION,
    stage: o.stage as RebalanceSagaStage,
    txHashes,
    planEpoch: typeof o.planEpoch === "string" ? o.planEpoch : undefined,
    lastErrorCode:
      typeof o.lastErrorCode === "string" ? (o.lastErrorCode as WorkerRetryErrorKind) : undefined,
    exitProceeds0: typeof o.exitProceeds0 === "string" ? o.exitProceeds0 : undefined,
    exitProceeds1: typeof o.exitProceeds1 === "string" ? o.exitProceeds1 : undefined,
  };
}

export function mergeRebalanceSagaPayload(
  payload: Record<string, unknown> | null | undefined,
  patch: Partial<RebalanceSagaV1>,
): Record<string, unknown> {
  const prev = payload && typeof payload === "object" ? { ...payload } : {};
  const prevSaga = parseRebalanceSaga(prev);
  const nextSaga: RebalanceSagaV1 = {
    version: REBALANCE_SAGA_VERSION,
    stage: patch.stage ?? prevSaga?.stage ?? "exit",
    txHashes: patch.txHashes ?? prevSaga?.txHashes,
    planEpoch: patch.planEpoch ?? prevSaga?.planEpoch,
    lastErrorCode: patch.lastErrorCode !== undefined ? patch.lastErrorCode : prevSaga?.lastErrorCode,
    exitProceeds0: patch.exitProceeds0 ?? prevSaga?.exitProceeds0,
    exitProceeds1: patch.exitProceeds1 ?? prevSaga?.exitProceeds1,
  };
  return { ...prev, rebalanceSaga: nextSaga };
}
