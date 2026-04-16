/** Base URL for API — use `/api` in dev (Vite proxy) or absolute URL in prod. */
export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL;
  if (env) return env.replace(/\/$/, "");
  return "/api";
}

export async function apiFetch(
  path: string,
  init?: RequestInit & { idempotencyKey?: string },
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
  const { idempotencyKey: _, ...rest } = init ?? {};
  const method = rest.method ?? "GET";
  const requestUrl = `${apiBase()}${path.startsWith("/") ? path : `/${path}`}`;
  const response = await fetch(requestUrl, {
    ...rest,
    headers,
    credentials: "include",
  });
  if (path === "/me" || path === "/wallet/pk") {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
      body: JSON.stringify({
        sessionId: "81007e",
        runId: "pk-connect-debug-pre-fix",
        hypothesisId: "H6",
        location: "apps/web/src/lib/api.ts:apiFetch",
        message: "API fetch completed",
        data: {
          path,
          method,
          requestUrl,
          responseUrl: response.url,
          ok: response.ok,
          status: response.status,
          debugSourceHeader: response.headers.get("x-arus-debug-source"),
          hasViteApiUrl: Boolean(import.meta.env.VITE_API_URL),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
  }
  return response;
}

/** Readable message from API JSON `{ error, detail? }` or raw body text. */
export async function readApiErrorBody(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const j = JSON.parse(text) as { error?: string; detail?: string };
    if (j.error && j.detail) return `${j.error}: ${j.detail}`;
    if (j.error) return j.error;
  } catch {
    /* not JSON */
  }
  return text || res.statusText;
}

export type MePatchPayload = {
  uiDefaultChainId?: number;
  locale?: string;
  utilizationPercent?: number;
};

export async function patchMe(payload: MePatchPayload): Promise<void> {
  const res = await apiFetch("/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readApiErrorBody(res));
}

export type NativeBalanceDto = {
  chainId: number;
  executorAddress: string;
  nativeWei: string | null;
  updatedAt: string | null;
};

export const NATIVE_BALANCE_REFRESH_EVENT = "arus:native-balance-refresh";
export const SESSION_READY_EVENT = "arus:session-ready";

export function notifyNativeBalanceRefresh() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NATIVE_BALANCE_REFRESH_EVENT));
  }
}

export function notifySessionReady() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(SESSION_READY_EVENT));
  }
}

export async function getNativeBalance(chainId: number): Promise<NativeBalanceDto> {
  const res = await apiFetch(`/wallet/native-balance?chainId=${encodeURIComponent(String(chainId))}`);
  if (!res.ok) throw new Error(await readApiErrorBody(res));
  return (await res.json()) as NativeBalanceDto;
}

export async function refreshNativeBalance(chainId: number): Promise<NativeBalanceDto> {
  const res = await apiFetch("/wallet/native-balance/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chainId }),
  });
  if (!res.ok) throw new Error(await readApiErrorBody(res));
  return (await res.json()) as NativeBalanceDto;
}
