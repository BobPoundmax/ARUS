import type { Env } from "../lib/env.js";
import { nowpaymentsGetMinimumPaymentAmount } from "./nowpaymentsClient.js";

export function parseMinAmountFromNowpaymentsResponse(body: Record<string, unknown>): number | null {
  const raw = body.min_amount;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function mergeEffectiveMinTopUpUsd(envFloorUsd: number, npMinUsd: number | null): number {
  if (npMinUsd === null) return envFloorUsd;
  return Math.max(envFloorUsd, npMinUsd);
}

/**
 * NOWPayments minimum USD for paying in `payCurrency`, floored by env.
 * No server-side cache: users expect a fresh value whenever they change coin/network.
 */
export async function resolveEffectiveMinTopUpUsdForPayCurrency(env: Env, payCurrency: string): Promise<number> {
  const code = payCurrency.trim().toLowerCase();
  const envFloor = env.NOWPAYMENTS_MIN_TOPUP_USD;

  const body = await nowpaymentsGetMinimumPaymentAmount(env, {
    currency_from: "usd",
    currency_to: code,
  });
  const npMin = parseMinAmountFromNowpaymentsResponse(body);
  const effective = mergeEffectiveMinTopUpUsd(envFloor, npMin);
  // #region agent log
  const rawMin = body.min_amount;
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2d8b1d" },
    body: JSON.stringify({
      sessionId: "2d8b1d",
      runId: "pre-fix",
      hypothesisId: "H4",
      location: "effectiveMinTopUpUsd.ts:resolveEffectiveMinTopUpUsdForPayCurrency",
      message: "NP min-amount merged",
      data: { code, envFloor, npMin, effective, rawMinType: typeof rawMin },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  return effective;
}

/** Reserved for symmetry with currency list refresh; min amounts are not cached server-side. */
export function invalidateEffectiveMinTopUpUsdCache(): void {}
