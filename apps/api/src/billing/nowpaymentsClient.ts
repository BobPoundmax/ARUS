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
