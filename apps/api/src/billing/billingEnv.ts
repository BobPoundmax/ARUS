import type { Env } from "../lib/env.js";

export function isBillingConfigured(env: Env): boolean {
  return Boolean(env.NOWPAYMENTS_API_KEY && env.NOWPAYMENTS_IPN_SECRET && env.API_PUBLIC_URL);
}
