import type { Env } from "../lib/env.js";

export type NowpaymentsCreatePaymentInput = {
  priceAmount: number;
  priceCurrency: string;
  payCurrency: string;
  orderId: string;
  orderDescription?: string;
  ipnCallbackUrl: string;
};

export function nowpaymentsApiBase(env: Env): string {
  return env.NOWPAYMENTS_API_BASE ?? "https://api.nowpayments.io/v1";
}

export async function nowpaymentsCreatePayment(
  env: Env,
  input: NowpaymentsCreatePaymentInput,
): Promise<Record<string, unknown>> {
  const key = env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("nowpayments_missing_api_key");

  const base = nowpaymentsApiBase(env);
  const body = {
    price_amount: input.priceAmount,
    price_currency: input.priceCurrency.toLowerCase(),
    pay_currency: input.payCurrency.toLowerCase(),
    order_id: input.orderId,
    order_description: input.orderDescription ?? "ARUS USD credit top-up",
    ipn_callback_url: input.ipnCallbackUrl,
  };

  const res = await fetch(`${base}/payment`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`nowpayments_invalid_json:${res.status}:${text.slice(0, 500)}`);
  }
  if (!res.ok) {
    throw new Error(`nowpayments_http_${res.status}:${JSON.stringify(json).slice(0, 800)}`);
  }
  return json;
}

/** GET /full-currencies — rows with currency, name, network (shape may vary). */
export async function nowpaymentsGetFullCurrencies(env: Env): Promise<unknown> {
  const key = env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("nowpayments_missing_api_key");
  const base = nowpaymentsApiBase(env);
  const res = await fetch(`${base}/full-currencies`, {
    headers: { "x-api-key": key },
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`nowpayments_full_currencies_invalid_json:${res.status}`);
  }
  if (!res.ok) {
    throw new Error(`nowpayments_full_currencies_${res.status}:${String(text).slice(0, 400)}`);
  }
  return json;
}

/** GET /currencies — list of pay_currency strings (fallback when full-currencies unavailable). */
export async function nowpaymentsGetCurrenciesList(env: Env): Promise<string[]> {
  const key = env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("nowpayments_missing_api_key");
  const base = nowpaymentsApiBase(env);
  const res = await fetch(`${base}/currencies`, { headers: { "x-api-key": key } });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`nowpayments_currencies_invalid_json:${res.status}`);
  }
  if (!res.ok) {
    throw new Error(`nowpayments_currencies_${res.status}:${String(text).slice(0, 400)}`);
  }
  if (json && typeof json === "object" && Array.isArray((json as { currencies?: unknown }).currencies)) {
    return (json as { currencies: string[] }).currencies.map((c) => String(c).toLowerCase());
  }
  if (Array.isArray(json)) return (json as unknown[]).map((c) => String(c).toLowerCase());
  return [];
}

export type NowpaymentsMinAmountInput = {
  currency_from: string;
  currency_to: string;
};

export type NowpaymentsEstimateInput = {
  amount: number;
  currency_from: string;
  currency_to: string;
};

/** GET /estimate — conversion quote (used to turn min crypto pay amount into USD). */
export async function nowpaymentsGetEstimate(
  env: Env,
  input: NowpaymentsEstimateInput,
): Promise<Record<string, unknown>> {
  const key = env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("nowpayments_missing_api_key");
  const base = nowpaymentsApiBase(env);
  const params = new URLSearchParams({
    amount: String(input.amount),
    currency_from: input.currency_from.trim().toLowerCase(),
    currency_to: input.currency_to.trim().toLowerCase(),
  });
  const res = await fetch(`${base}/estimate?${params.toString()}`, {
    headers: { "x-api-key": key },
  });
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`nowpayments_estimate_invalid_json:${res.status}:${text.slice(0, 500)}`);
  }
  if (!res.ok) {
    throw new Error(`nowpayments_estimate_http_${res.status}:${JSON.stringify(json).slice(0, 800)}`);
  }
  return json;
}

/** GET /min-amount — minimum amount for a currency pair (no payment created). */
export async function nowpaymentsGetMinimumPaymentAmount(
  env: Env,
  input: NowpaymentsMinAmountInput,
): Promise<Record<string, unknown>> {
  const key = env.NOWPAYMENTS_API_KEY;
  if (!key) throw new Error("nowpayments_missing_api_key");
  const base = nowpaymentsApiBase(env);
  const params = new URLSearchParams({
    currency_from: input.currency_from.trim().toLowerCase(),
    currency_to: input.currency_to.trim().toLowerCase(),
  });
  const res = await fetch(`${base}/min-amount?${params.toString()}`, {
    headers: { "x-api-key": key },
  });
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`nowpayments_min_amount_invalid_json:${res.status}:${text.slice(0, 500)}`);
  }
  if (!res.ok) {
    throw new Error(`nowpayments_min_amount_http_${res.status}:${JSON.stringify(json).slice(0, 800)}`);
  }
  return json;
}
