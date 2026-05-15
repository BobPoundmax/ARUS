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
  const merged = mergeEffectiveMinTopUpUsd(envFloor, npMin);
  // #region agent log
  void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1a687c" },
    body: JSON.stringify({
      sessionId: "1a687c",
      location: "effectiveMinTopUpUsd.ts:resolveEffectiveMinTopUpUsdForPayCurrency",
      message: "np_min_topup_merge",
      data: {
        hypothesisId: "H1_H2_H4",
        payCurrency: code,
        envFloor,
        rawMinAmount: body.min_amount,
        npMinParsed: npMin,
        mergedUsd: merged,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  return merged;
}

/** Reserved for symmetry with currency list refresh; min amounts are not cached server-side. */
export function invalidateEffectiveMinTopUpUsdCache(): void {}
