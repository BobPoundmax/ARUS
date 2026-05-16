/** Base URL for API — use `/api` in dev (Vite proxy) or absolute URL in prod. */
export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL;
  if (env) return env.replace(/\/$/, "");
  if (import.meta.env.DEV) return "/api";
  return "";
}

let sessionBearerToken: string | undefined;

export function setSessionBearerToken(token: string | undefined) {
  sessionBearerToken = token && token.length > 0 ? token : undefined;
}

export const ACCESS_RESTRICTED_EVENT = "arus:access-restricted";

export function notifyAccessRestricted() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ACCESS_RESTRICTED_EVENT));
  }
}

export async function apiFetch(
  path: string,
  init?: RequestInit & { idempotencyKey?: string },
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
  if (sessionBearerToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${sessionBearerToken}`);
  }
  const { idempotencyKey: _, ...rest } = init ?? {};
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${apiBase()}${normalizedPath}`;
  // #region agent log
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers,
      credentials: "include",
    });
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1239ed" },
      body: JSON.stringify({
        sessionId: "1239ed",
        hypothesisId: "H1",
        location: "web/api.ts:apiFetch",
        message: "fetch_network_error",
        data: {
          path: normalizedPath.slice(0, 120),
          apiBaseLen: apiBase().length,
          apiBaseIsEmpty: apiBase() === "",
          isDev: import.meta.env.DEV,
          errName: err.name,
          errMessage: err.message,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    throw e;
  }
  // #endregion
  if (res.status === 403 && typeof window !== "undefined") {
    void res
      .clone()
      .json()
      .then((j: unknown) => {
        const err = typeof j === "object" && j && "error" in j ? (j as { error?: string }).error : undefined;
        if (err === "access_restricted") {
          notifyAccessRestricted();
        }
      })
      .catch(() => {
        /* not JSON */
      });
  }
  return res;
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
/** Fired after `GET /me` successfully reconciled wallet/profile from the server (source of truth). */
export const ME_SYNCED_EVENT = "arus:me-synced";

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

export function notifyMeSynced() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ME_SYNCED_EVENT));
  }
}

/**
 * Resolves when `GET /me` succeeds (session cookie present) or after timeout.
 * Used before wallet mutations on mobile: user may submit PK before `/auth/telegram` finishes.
 */
export function waitUntilMeAuthorized(timeoutMs = 22_000): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    /** DOM timers return `number`; avoid `NodeJS.Timeout` from composite/tsconfig leakage on CI. */
    let iv: number | undefined;
    let to: number | undefined;

    const cleanup = () => {
      window.removeEventListener(SESSION_READY_EVENT, onReady);
      if (iv !== undefined) window.clearInterval(iv);
      if (to !== undefined) window.clearTimeout(to);
    };

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };

    const tryMe = async () => {
      if (settled) return;
      try {
        const r = await apiFetch("/me");
        if (r.ok) finish(true);
      } catch {
        /* network */
      }
    };

    const onReady = () => {
      void tryMe();
    };

    window.addEventListener(SESSION_READY_EVENT, onReady);
    iv = window.setInterval(() => void tryMe(), 450);
    void tryMe();
    to = window.setTimeout(() => finish(false), timeoutMs);
  });
}

export async function getNativeBalance(chainId: number): Promise<NativeBalanceDto> {
  const res = await apiFetch(`/wallet/native-balance?chainId=${encodeURIComponent(String(chainId))}`);
  if (!res.ok) throw new Error(await readApiErrorBody(res));
  const raw = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("invalid_native_balance_json");
  }
  return parseNativeBalanceDto(payload);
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
    throw new Error("invalid_native_balance_json");
  }
  return parseNativeBalanceDto(payload);
}
