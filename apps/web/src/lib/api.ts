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
