import type { Env } from "../lib/env.js";
import { nowpaymentsGetMinimumPaymentAmount } from "./nowpaymentsClient.js";

const CACHE_TTL_MS = 60_000;

const cache = new Map<string, { expires: number; effectiveMin: number }>();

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
 * Short-lived in-memory cache per pay code to limit API churn when the user flips the picker.
 */
export async function resolveEffectiveMinTopUpUsdForPayCurrency(env: Env, payCurrency: string): Promise<number> {
  const code = payCurrency.trim().toLowerCase();
  const envFloor = env.NOWPAYMENTS_MIN_TOPUP_USD;
  const now = Date.now();
  const hit = cache.get(code);
  if (hit && hit.expires > now) return hit.effectiveMin;

  const body = await nowpaymentsGetMinimumPaymentAmount(env, {
    currency_from: "usd",
    currency_to: code,
  });
  const npMin = parseMinAmountFromNowpaymentsResponse(body);
  const effective = mergeEffectiveMinTopUpUsd(envFloor, npMin);
  cache.set(code, { expires: now + CACHE_TTL_MS, effectiveMin: effective });
  return effective;
}

export function invalidateEffectiveMinTopUpUsdCache(): void {
  cache.clear();
}
