/** Base URL for API — use `/api` in dev (Vite proxy) or absolute URL in prod. */
export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL;
  if (env) return env.replace(/\/$/, "");
  if (import.meta.env.DEV) return "/api";
  return "";
}

export async function apiFetch(
  path: string,
  init?: RequestInit & { idempotencyKey?: string },
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
  const { idempotencyKey: _, ...rest } = init ?? {};
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const primaryUrl = `${apiBase()}${normalizedPath}`;
  const isAuthRelated = path === "/auth/telegram";
  const isBalanceRelated = path === "/me" || path.startsWith("/wallet/native-balance");
  const isLogged = isAuthRelated || isBalanceRelated;
  const method = init?.method ?? "GET";
  const response = await fetch(primaryUrl, {
    ...rest,
    headers,
    credentials: "include",
  });
  if (isLogged) {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: isAuthRelated ? "H13" : "H7",
        location: "api.ts:apiFetch:response",
        message: "apiFetch response for tracked endpoint",
        data: {
          path,
          method,
          primaryUrl,
          responseUrl: response.url,
          status: response.status,
          ok: response.ok,
          origin: typeof window !== "undefined" ? window.location.origin : null,
          isDev: import.meta.env.DEV,
          envApiUrl: import.meta.env.VITE_API_URL ?? null,
          hasDocumentCookie: typeof document !== "undefined" ? document.cookie.length > 0 : null,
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

function isNativeWei(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^\d+$/.test(value));
}

function parseNativeBalanceDto(payload: unknown): NativeBalanceDto {
  if (!payload || typeof payload !== "object") {
    throw new Error("invalid_native_balance_payload");
  }
  const data = payload as Record<string, unknown>;
  if (typeof data.chainId !== "number" || !Number.isInteger(data.chainId)) {
    throw new Error("invalid_native_balance_payload");
  }
  if (typeof data.executorAddress !== "string" || data.executorAddress.length === 0) {
    throw new Error("invalid_native_balance_payload");
  }
  if (!isNativeWei(data.nativeWei)) {
    throw new Error("invalid_native_balance_payload");
  }
  if (data.updatedAt !== null && typeof data.updatedAt !== "string") {
    throw new Error("invalid_native_balance_payload");
  }
  return {
    chainId: data.chainId,
    executorAddress: data.executorAddress,
    nativeWei: data.nativeWei,
    updatedAt: data.updatedAt,
  };
}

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
  const raw = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: "H11",
        location: "api.ts:getNativeBalance:json-parse-error",
        message: "native balance get returned non-json body",
        data: {
          chainId,
          status: res.status,
          contentType: res.headers.get("content-type"),
          rawPrefix: raw.slice(0, 120),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    throw new Error("invalid_native_balance_json");
  }
  try {
    return parseNativeBalanceDto(payload);
  } catch {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: "H11",
        location: "api.ts:getNativeBalance:dto-parse-error",
        message: "native balance get payload shape mismatch",
        data: {
          chainId,
          status: res.status,
          contentType: res.headers.get("content-type"),
          payloadKeys:
            payload && typeof payload === "object" ? Object.keys(payload as Record<string, unknown>) : null,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    throw new Error("invalid_native_balance_payload");
  }
}

export async function refreshNativeBalance(chainId: number): Promise<NativeBalanceDto> {
  const res = await apiFetch("/wallet/native-balance/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chainId }),
  });
  if (!res.ok) throw new Error(await readApiErrorBody(res));
  const raw = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: "H11",
        location: "api.ts:refreshNativeBalance:json-parse-error",
        message: "native balance refresh returned non-json body",
        data: {
          chainId,
          status: res.status,
          contentType: res.headers.get("content-type"),
          rawPrefix: raw.slice(0, 120),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    throw new Error("invalid_native_balance_json");
  }
  try {
    return parseNativeBalanceDto(payload);
  } catch {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: "H11",
        location: "api.ts:refreshNativeBalance:dto-parse-error",
        message: "native balance refresh payload shape mismatch",
        data: {
          chainId,
          status: res.status,
          contentType: res.headers.get("content-type"),
          payloadKeys:
            payload && typeof payload === "object" ? Object.keys(payload as Record<string, unknown>) : null,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    throw new Error("invalid_native_balance_payload");
  }
}
