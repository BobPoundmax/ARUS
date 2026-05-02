import { apiFetch, readApiErrorBody } from "./api";

export type SyncPositionWithRetryOptions = {
  /** When true, RPC has likely already included txs (e.g. PK execute waited for receipts). */
  presumeMined?: boolean;
};

const DELAY_BEFORE_SYNC_MS_MINED = 450;
const DELAY_BEFORE_SYNC_MS_UNMINED = 2500;
const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 1600;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Calls `POST /positions/:id/sync` with an initial delay (so the chain can include the tx)
 * and retries on 502 (sync_failed / transient RPC), with exponential backoff.
 */
export async function syncPositionWithRetry(
  positionId: string,
  options: SyncPositionWithRetryOptions = {},
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const initialDelay = options.presumeMined ? DELAY_BEFORE_SYNC_MS_MINED : DELAY_BEFORE_SYNC_MS_UNMINED;
  await sleep(initialDelay);

  let lastDetail = "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const res = await apiFetch(`/positions/${encodeURIComponent(positionId)}/sync`, { method: "POST" });
    if (res.ok) {
      return { ok: true };
    }
    lastDetail = await readApiErrorBody(res);
    if (res.status !== 502) {
      return { ok: false, detail: lastDetail };
    }
    if (attempt < MAX_ATTEMPTS - 1) {
      await sleep(BASE_BACKOFF_MS * 2 ** attempt);
    }
  }
  return { ok: false, detail: lastDetail };
}
