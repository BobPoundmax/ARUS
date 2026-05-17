import { apiFetch } from "./api.js";

export type SettlePlatformFeeOperation = "collect" | "close" | "rebalance";

export function creditBalanceAllowsRebalance(usdCreditBalance: string | null | undefined): boolean {
  if (usdCreditBalance === null || usdCreditBalance === undefined) return true;
  const n = Number(usdCreditBalance);
  return Number.isFinite(n) && n > 0;
}

export async function settlePlatformFeeAfterTx(
  positionId: string,
  operation: SettlePlatformFeeOperation,
  idempotencyKey: string,
): Promise<{ ok: true; usdCreditBalance: string } | { ok: false; status: number; error: string }> {
  const res = await apiFetch(`/positions/${positionId}/settle-platform-fee`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation, idempotencyKey }),
  });
  if (!res.ok) {
    let error = "settle_failed";
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) error = j.error;
    } catch {
      /* ignore */
    }
    return { ok: false, status: res.status, error };
  }
  const data = (await res.json()) as { usdCreditBalance?: string };
  return { ok: true, usdCreditBalance: data.usdCreditBalance ?? "0" };
}
