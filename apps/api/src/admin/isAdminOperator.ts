import type { Env } from "../lib/env.js";

/** Parsed allowlists from env (comma-separated). */
function parseIdAllowlist(raw: string): Set<number> {
  const set = new Set<number>();
  for (const part of raw.split(",")) {
    const n = Number.parseInt(part.trim(), 10);
    if (Number.isFinite(n)) set.add(n);
  }
  return set;
}

function parseUsernameAllowlist(raw: string): Set<string> {
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const s = part.trim().toLowerCase();
    if (s.length > 0) set.add(s);
  }
  return set;
}

export function isAdminOperator(
  env: Env,
  tg: { id: number; username?: string },
): boolean {
  const ids = parseIdAllowlist(env.ADMIN_ALLOWED_TELEGRAM_IDS);
  const names = parseUsernameAllowlist(env.ADMIN_ALLOWED_TELEGRAM_USERNAMES);
  if (ids.size === 0 && names.size === 0) return false;
  if (ids.has(tg.id)) return true;
  const u = tg.username?.trim();
  if (u && names.has(u.toLowerCase())) return true;
  return false;
}
