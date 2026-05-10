import type { WorkerRetryErrorKind } from "./jobRetry.js";

export const REBALANCE_SAGA_VERSION = 1 as const;

export type RebalanceSagaStage = "exit" | "tail";

export type RebalanceSagaV1 = {
  version: typeof REBALANCE_SAGA_VERSION;
  stage: RebalanceSagaStage;
  txHashes?: string[];
  planEpoch?: string;
  lastErrorCode?: WorkerRetryErrorKind;
};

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
  };
  return { ...prev, rebalanceSaga: nextSaga };
}
