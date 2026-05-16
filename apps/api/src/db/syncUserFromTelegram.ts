import { eq } from "drizzle-orm";
import { grantSignupPromo } from "../billing/promo.js";
import { isUserBanned } from "../lib/banPolicy.js";
import { normalizeTelegramUsername, type TelegramInitDataUser } from "../lib/telegram.js";
import type { Db } from "./client.js";
import { users } from "./schema.js";

export type SyncUserFromTelegramResult =
  | { ok: false; reason: "banned" }
  | { ok: true; userId: string; isNew: boolean };

export type SyncUserFromTelegramOptions = {
  /** Admin panel login must not be blocked by users.banned_at (operators may ban their own row while testing). */
  skipBanCheck?: boolean;
};

export async function syncUserFromTelegramAuth(
  db: Db,
  tg: TelegramInitDataUser,
  opts?: SyncUserFromTelegramOptions,
): Promise<SyncUserFromTelegramResult> {
  const telegramUsername = normalizeTelegramUsername(tg.username);

  const existing = await db
    .select({
      id: users.id,
      bannedAt: users.bannedAt,
      telegramUsername: users.telegramUsername,
    })
    .from(users)
    .where(eq(users.telegramId, tg.id))
    .limit(1);

  if (existing[0]) {
    if (!opts?.skipBanCheck && isUserBanned(existing[0].bannedAt)) {
      return { ok: false, reason: "banned" };
    }
    if (existing[0].telegramUsername !== telegramUsername) {
      await db.update(users).set({ telegramUsername }).where(eq(users.id, existing[0].id));
    }
    return { ok: true, userId: existing[0].id, isNew: false };
  }

  const [row] = await db
    .insert(users)
    .values({ telegramId: tg.id, telegramUsername })
    .returning();
  if (!row) throw new Error("create_user");

  await grantSignupPromo(db, row.id);
  return { ok: true, userId: row.id, isNew: true };
}
