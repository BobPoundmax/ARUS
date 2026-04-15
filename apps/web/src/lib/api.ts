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
  return fetch(`${apiBase()}${path.startsWith("/") ? path : `/${path}`}`, {
    ...rest,
    headers,
    credentials: "include",
  });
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
