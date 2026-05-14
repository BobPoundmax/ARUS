import type { Env } from "../lib/env.js";
import { nowpaymentsGetCurrenciesList, nowpaymentsGetFullCurrencies } from "./nowpaymentsClient.js";
import {
  type BillingCurrencyOptionsPayload,
  type FlatCurrencyRow,
  buildNetworkPayload,
  extractRowsFromFullCurrencies,
  parsePayCurrencyAllowlist,
  pickBillingDefaults,
  rowsFromPlainCodes,
} from "./currencyOptionsModel.js";
import { filterBillingRowsForSupportedChains, resolveBillingRowChainId } from "./billingChainFilter.js";

export type { BillingCoinOption, BillingCurrencyOptionsPayload, BillingNetworkOption } from "./currencyOptionsModel.js";

const CACHE_TTL_MS = 10 * 60 * 1000;

let cache: { expires: number; payload: BillingCurrencyOptionsPayload; validCodes: Set<string> } | null = null;

export async function getBillingCurrencyOptions(
  env: Env,
  refresh: boolean,
): Promise<{ payload: BillingCurrencyOptionsPayload; validCodes: Set<string> }> {
  const now = Date.now();
  if (!refresh && cache && cache.expires > now) {
    return { payload: cache.payload, validCodes: cache.validCodes };
  }

  const allowlist = parsePayCurrencyAllowlist(env.NOWPAYMENTS_ALLOWED_PAY_CURRENCIES);

  let rows: FlatCurrencyRow[] = [];
  try {
    const full = await nowpaymentsGetFullCurrencies(env);
    rows = extractRowsFromFullCurrencies(full);
  } catch {
    rows = rowsFromPlainCodes(await nowpaymentsGetCurrenciesList(env));
  }

  rows = filterBillingRowsForSupportedChains(rows);

  const { networks, validCodes } = buildNetworkPayload(rows, allowlist, resolveBillingRowChainId);
  const defaults = pickBillingDefaults(env.NOWPAYMENTS_DEFAULT_PAY_CURRENCY, networks, validCodes);
  const payload: BillingCurrencyOptionsPayload = {
    networks,
    defaultNetworkId: defaults.defaultNetworkId,
    defaultPayCurrency: defaults.defaultPayCurrency,
    minTopUpUsd: env.NOWPAYMENTS_MIN_TOPUP_USD,
    maxTopUpUsd: env.NOWPAYMENTS_MAX_TOPUP_USD,
  };

  cache = {
    expires: now + CACHE_TTL_MS,
    payload,
    validCodes,
  };
  return { payload, validCodes };
}

export function invalidateBillingCurrencyOptionsCache(): void {
  cache = null;
}

export { parsePayCurrencyAllowlist } from "./currencyOptionsModel.js";
