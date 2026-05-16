/** Base URL for API — `/api` in dev (Vite proxy) or `VITE_API_URL` in prod. */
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

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (sessionBearerToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${sessionBearerToken}`);
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${apiBase()}${normalizedPath}`;
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers, credentials: "include" });
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1239ed" },
      body: JSON.stringify({
        sessionId: "1239ed",
        hypothesisId: "H1-admin",
        location: "admin/api.ts:apiFetch",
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
  return res;
}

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
