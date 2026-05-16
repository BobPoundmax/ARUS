/** From `apps/admin/.env.production` at build time; fallback if Render omits `VITE_API_URL`. */
const PROD_API_FALLBACK = "https://arus-api-7tzm.onrender.com";

/** Base URL for API — `/api` in dev (Vite proxy) or `VITE_API_URL` in prod. */
export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL;
  if (typeof env === "string" && env.trim().length > 0) {
    return env.trim().replace(/\/$/, "");
  }
  if (import.meta.env.DEV) return "/api";
  return PROD_API_FALLBACK;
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
  return fetch(url, { ...init, headers, credentials: "include" });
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
