import type { Env } from "../lib/env.js";
import { nowpaymentsGetEstimate, nowpaymentsGetMinimumPaymentAmount } from "./nowpaymentsClient.js";

export function parseMinAmountFromNowpaymentsResponse(body: Record<string, unknown>): number | null {
  const raw = body.min_amount;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function parseEstimatedAmountFromNowpaymentsResponse(body: Record<string, unknown>): number | null {
  const raw = body.estimated_amount;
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

function agentLog(data: Record<string, unknown>): void {
  // #region agent log
  void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1a687c" },
    body: JSON.stringify({
      sessionId: "1a687c",
      location: "effectiveMinTopUpUsd.ts:resolveEffectiveMinTopUpUsdForPayCurrency",
      message: "np_min_topup_merge",
      data: { hypothesisId: "post-fix-verify", ...data },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
}

/**
 * NOWPayments minimum USD invoice for paying in `payCurrency`, floored by env.
 * Uses pay→outcome min (NOWPayments status-page semantics) + estimate→usd when pay ≠ outcome;
 * falls back to legacy usd→pay min-amount if that path fails.
 */
export async function resolveEffectiveMinTopUpUsdForPayCurrency(env: Env, payCurrency: string): Promise<number> {
  const code = payCurrency.trim().toLowerCase();
  const envFloor = env.NOWPAYMENTS_MIN_TOPUP_USD;
  const outcome =
    env.NOWPAYMENTS_OUTCOME_CURRENCY?.trim().toLowerCase() ||
    env.NOWPAYMENTS_DEFAULT_PAY_CURRENCY.trim().toLowerCase();

  async function legacyUsdToPay(): Promise<{ merged: number; rawMinAmount: unknown }> {
    const body = await nowpaymentsGetMinimumPaymentAmount(env, {
      currency_from: "usd",
      currency_to: code,
    });
    const npMin = parseMinAmountFromNowpaymentsResponse(body);
    return { merged: mergeEffectiveMinTopUpUsd(envFloor, npMin), rawMinAmount: body.min_amount };
  }

  if (!outcome || code === outcome) {
    const { merged, rawMinAmount } = await legacyUsdToPay();
    agentLog({
      branch: "legacy_same_as_outcome_or_no_outcome",
      payCurrency: code,
      outcome,
      envFloor,
      rawMinAmount,
      mergedUsd: merged,
    });
    return merged;
  }

  try {
    const bodyPair = await nowpaymentsGetMinimumPaymentAmount(env, {
      currency_from: code,
      currency_to: outcome,
    });
    const minPayUnits = parseMinAmountFromNowpaymentsResponse(bodyPair);
    if (minPayUnits === null) {
      const { merged, rawMinAmount } = await legacyUsdToPay();
      agentLog({
        branch: "fallback_legacy_null_min_pay",
        payCurrency: code,
        outcome,
        envFloor,
        pairRawMin: bodyPair.min_amount,
        rawMinAmount,
        mergedUsd: merged,
      });
      return merged;
    }
    const estBody = await nowpaymentsGetEstimate(env, {
      amount: minPayUnits,
      currency_from: code,
      currency_to: "usd",
    });
    const usdMin = parseEstimatedAmountFromNowpaymentsResponse(estBody);
    const merged = mergeEffectiveMinTopUpUsd(envFloor, usdMin);
    agentLog({
      branch: "pay_to_outcome_est_usd",
      payCurrency: code,
      outcome,
      envFloor,
      minPayUnits,
      pairRawMin: bodyPair.min_amount,
      estRaw: estBody.estimated_amount,
      mergedUsd: merged,
    });
    return merged;
  } catch {
    const { merged, rawMinAmount } = await legacyUsdToPay();
    agentLog({
      branch: "fallback_legacy_catch",
      payCurrency: code,
      outcome,
      envFloor,
      rawMinAmount,
      mergedUsd: merged,
    });
    return merged;
  }
}

/** Reserved for symmetry with currency list refresh; min amounts are not cached server-side. */
export function invalidateEffectiveMinTopUpUsdCache(): void {}
