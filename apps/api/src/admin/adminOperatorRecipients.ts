import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import type { Env } from "../lib/env.js";

/** Parsed allowlists from env (comma-separated). */
export function parseIdAllowlist(raw: string): Set<number> {
  const set = new Set<number>();
  for (const part of raw.split(",")) {
    const n = Number.parseInt(part.trim(), 10);
    if (Number.isFinite(n)) set.add(n);
  }
  return set;
}

export function parseUsernameAllowlist(raw: string): Set<string> {
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const s = part.trim().toLowerCase();
    if (s.length > 0) set.add(s);
  }
  return set;
}

/** Unique Telegram user IDs for admin notify (one message per operator). */
export async function listAdminOperatorTelegramIds(env: Env, db?: Db): Promise<number[]> {
  const ids = parseIdAllowlist(env.ADMIN_ALLOWED_TELEGRAM_IDS);
  const names = parseUsernameAllowlist(env.ADMIN_ALLOWED_TELEGRAM_USERNAMES);
  if (ids.size === 0 && names.size === 0) return [];

  if (db && names.size > 0) {
    for (const username of names) {
      const [row] = await db
        .select({ telegramId: users.telegramId })
        .from(users)
        .where(sql`lower(${users.telegramUsername}) = ${username}`)
        .limit(1);
      if (row) ids.add(Number(row.telegramId));
    }
  }

  return Array.from(ids);
}
