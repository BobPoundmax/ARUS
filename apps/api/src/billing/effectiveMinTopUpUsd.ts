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

  async function legacyUsdToPay(): Promise<number> {
    const body = await nowpaymentsGetMinimumPaymentAmount(env, {
      currency_from: "usd",
      currency_to: code,
    });
    const npMin = parseMinAmountFromNowpaymentsResponse(body);
    return mergeEffectiveMinTopUpUsd(envFloor, npMin);
  }

  if (!outcome || code === outcome) {
    return legacyUsdToPay();
  }

  try {
    const bodyPair = await nowpaymentsGetMinimumPaymentAmount(env, {
      currency_from: code,
      currency_to: outcome,
    });
    const minPayUnits = parseMinAmountFromNowpaymentsResponse(bodyPair);
    if (minPayUnits === null) {
      return legacyUsdToPay();
    }
    const estBody = await nowpaymentsGetEstimate(env, {
      amount: minPayUnits,
      currency_from: code,
      currency_to: "usd",
    });
    const usdMin = parseEstimatedAmountFromNowpaymentsResponse(estBody);
    return mergeEffectiveMinTopUpUsd(envFloor, usdMin);
  } catch {
    return legacyUsdToPay();
  }
}

/** Reserved for symmetry with currency list refresh; min amounts are not cached server-side. */
export function invalidateEffectiveMinTopUpUsdCache(): void {}
