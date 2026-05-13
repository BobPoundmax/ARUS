import { createHmac, timingSafeEqual } from "node:crypto";

/** Deep-sort object keys for NOWPayments IPN HMAC (see their IPN docs). */
export function sortKeysDeep(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  const o = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(o).sort()) {
    sorted[k] = sortKeysDeep(o[k]);
  }
  return sorted;
}

export function canonicalJsonForNowpaymentsIpn(body: unknown): string {
  return JSON.stringify(sortKeysDeep(body));
}

/**
 * Verifies `x-nowpayments-sig` per NOWPayments IPN (HMAC-SHA512 over canonical JSON).
 */
export function verifyNowpaymentsIpnSignature(
  body: unknown,
  signatureHeader: string | string[] | undefined,
  ipnSecret: string,
): boolean {
  const sig = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
  if (!sig || !ipnSecret) return false;
  const canonical = canonicalJsonForNowpaymentsIpn(body);
  const h = createHmac("sha512", ipnSecret).update(canonical, "utf8").digest("hex");
  try {
    const a = Buffer.from(h, "utf8");
    const b = Buffer.from(sig.trim(), "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function npPaymentIdFromBody(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const id = (body as Record<string, unknown>).payment_id;
  if (id === undefined || id === null) return undefined;
  return String(id);
}

export function npPaymentStatusFromBody(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const s = (body as Record<string, unknown>).payment_status;
  return typeof s === "string" ? s : undefined;
}
