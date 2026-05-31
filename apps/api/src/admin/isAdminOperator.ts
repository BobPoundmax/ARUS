import type { Env } from "../lib/env.js";
import { parseIdAllowlist, parseUsernameAllowlist } from "./adminOperatorRecipients.js";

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
