import { apiFetch } from "./api";

export type RebalanceJobStatus = {
  inFlight: boolean;
  job: { status: string; lastError: string | null; sagaStage: string | null } | null;
};

export async function fetchRebalanceJobStatus(
  positionId: string,
): Promise<RebalanceJobStatus | null> {
  const res = await apiFetch(`/positions/${encodeURIComponent(positionId)}/rebalance/status`);
  if (!res.ok) return null;
  return (await res.json()) as RebalanceJobStatus;
}

export type WaitForRebalanceOptions = {
  intervalMs?: number;
  timeoutMs?: number;
  /** Set `cancelled` to true to stop polling early (e.g. on unmount). */
  signal?: { cancelled: boolean };
};

const DEFAULT_INTERVAL_MS = 2_500;
const DEFAULT_TIMEOUT_MS = 180_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll `GET /positions/:id/rebalance/status` until the worker rebalance/recovery job is no longer
 * in flight (or until timeout). Returns the last observed status so callers can surface failures.
 */
export async function waitForRebalanceJobToSettle(
  positionId: string,
  options: WaitForRebalanceOptions = {},
): Promise<RebalanceJobStatus | null> {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();
  let last: RebalanceJobStatus | null = null;
  for (;;) {
    if (options.signal?.cancelled) return last;
    last = await fetchRebalanceJobStatus(positionId);
    if (!last || !last.inFlight) return last;
    if (Date.now() - start > timeoutMs) return last;
    await sleep(intervalMs);
  }
}
