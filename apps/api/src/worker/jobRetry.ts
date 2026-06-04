import type { Env } from "../lib/env.js";

export type WorkerRetryErrorKind =
  | "retryable_rpc"
  | "retryable_gas"
  | "retryable_slippage"
  | "retryable_unknown"
  | "fatal";

const FATAL_SUBSTRINGS = [
  "pk_wallet_required",
  "wallet_mismatch",
  "missing_sync_snapshot",
  "invalid_rebalance_tick_range",
  "rebalance_tick_range_out_of_bounds",
  "unsupported_chain",
  "rebalance_job_missing_context",
  "position_not_found",
  "sync_job_missing_position_id",
  "rebalance_mint_below_deposit_threshold",
] as const;

export function isFatalWorkerMessage(message: string): boolean {
  const m = message.toLowerCase();
  for (const s of FATAL_SUBSTRINGS) {
    if (message.includes(s) || m.includes(s.toLowerCase())) return true;
  }
  return false;
}

/**
 * Classify an error for backoff tuning and payload hints.
 */
export function classifyWorkerError(message: string): WorkerRetryErrorKind {
  if (isFatalWorkerMessage(message)) return "fatal";
  const lower = message.toLowerCase();
  if (
    lower.includes("gas_fee_above_cap") ||
    lower.includes("fee cap") ||
    lower.includes("max fee per gas") ||
    lower.includes("underpriced")
  ) {
    return "retryable_gas";
  }
  if (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("timeout") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("503") ||
    lower.includes("502")
  ) {
    return "retryable_rpc";
  }
  if (
    lower.includes("slippage") ||
    lower.includes("amount out") ||
    lower.includes("too little received") ||
    lower.includes("stf") ||
    lower.includes("transfer helper")
  ) {
    return "retryable_slippage";
  }
  return "retryable_unknown";
}

export function computeRunAfterFromBackoff(
  env: Env,
  attempt: number,
  kind: WorkerRetryErrorKind,
): Date {
  const base = env.WORKER_RETRY_BACKOFF_MS_BASE;
  const cap = env.WORKER_RETRY_BACKOFF_CAP_MS;
  const exp = Math.min(attempt, 12);
  let ms = Math.min(cap, base * 2 ** exp);
  if (kind === "retryable_gas") {
    ms = Math.min(cap, ms * 2);
  }
  return new Date(Date.now() + ms);
}
