import { useQuery, type QueryClient } from "@tanstack/react-query";
import { apiFetch, readApiErrorBody, waitUntilMeAuthorized } from "../lib/api";
import type { CurrencyOptionsResponse } from "../lib/billingUtils";

const BILLING_STALE_MS = 10 * 60 * 1000;
const BILLING_GC_MS = 30 * 60 * 1000;

export const billingQueryKeys = {
  currencyOptions: ["billing", "currency-options"] as const,
  minTopUp: (payCurrency: string) => ["billing", "min-top-up", payCurrency] as const,
  ledger: (limit: number) => ["billing", "ledger", limit] as const,
};

export type BillingLedgerEntry = {
  id: string;
  amount: string;
  type: string;
  reference: Record<string, unknown>;
  createdAt: string;
};

async function authorizedFetch(path: string, init?: RequestInit): Promise<Response> {
  let res = await apiFetch(path, init);
  if (res.status === 401) {
    if (!(await waitUntilMeAuthorized(22_000))) {
      throw new Error("session_wait_timeout");
    }
    res = await apiFetch(path, init);
  }
  return res;
}

export async function fetchBillingCurrencyOptions(refresh: boolean): Promise<CurrencyOptionsResponse> {
  const path = refresh
    ? "/billing/nowpayments/currency-options?refresh=1"
    : "/billing/nowpayments/currency-options";
  const res = await authorizedFetch(path);
  if (res.status === 503) {
    return {
      networks: [],
      defaultNetworkId: null,
      defaultPayCurrency: null,
    };
  }
  if (!res.ok) {
    throw new Error(await readApiErrorBody(res));
  }
  return (await res.json()) as CurrencyOptionsResponse;
}

export async function fetchBillingMinTopUpUsd(payCurrency: string): Promise<number | null> {
  const pay = payCurrency.trim().toLowerCase();
  if (!pay) return null;
  const path = `/billing/nowpayments/min-top-up-usd?pay_currency=${encodeURIComponent(pay)}`;
  const res = await authorizedFetch(path);
  if (res.status === 503 || !res.ok) return null;
  const d = (await res.json()) as { minTopUpUsd?: number };
  return Number.isFinite(d.minTopUpUsd ?? NaN) ? (d.minTopUpUsd as number) : null;
}

export function useBillingCurrencyOptions(enabled = true) {
  return useQuery({
    queryKey: billingQueryKeys.currencyOptions,
    queryFn: () => fetchBillingCurrencyOptions(false),
    staleTime: BILLING_STALE_MS,
    gcTime: BILLING_GC_MS,
    enabled,
  });
}

export function useBillingMinTopUpUsd(payCurrency: string, enabled = true) {
  const pay = payCurrency.trim().toLowerCase();
  return useQuery({
    queryKey: billingQueryKeys.minTopUp(pay),
    queryFn: () => fetchBillingMinTopUpUsd(pay),
    staleTime: BILLING_STALE_MS,
    gcTime: BILLING_GC_MS,
    enabled: enabled && pay.length > 0,
  });
}

export async function fetchBillingLedger(limit = 20): Promise<BillingLedgerEntry[]> {
  const res = await authorizedFetch(`/billing/ledger?limit=${limit}`);
  if (!res.ok) {
    throw new Error(await readApiErrorBody(res));
  }
  const data = (await res.json()) as { entries?: BillingLedgerEntry[] };
  return Array.isArray(data.entries) ? data.entries : [];
}

export function useBillingLedger(limit = 20, enabled = true) {
  return useQuery({
    queryKey: billingQueryKeys.ledger(limit),
    queryFn: () => fetchBillingLedger(limit),
    staleTime: 60_000,
    gcTime: BILLING_GC_MS,
    enabled,
  });
}

export async function refreshBillingCurrencyOptions(queryClient: QueryClient): Promise<CurrencyOptionsResponse> {
  const data = await fetchBillingCurrencyOptions(true);
  queryClient.setQueryData(billingQueryKeys.currencyOptions, data);
  return data;
}
