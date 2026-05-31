import { eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { profiles, users } from "../db/schema.js";
import { listAdminOperatorTelegramIds } from "../admin/adminOperatorRecipients.js";
import { isAdminOperator } from "../admin/isAdminOperator.js";
import {
  adminDepositNotifyMessage,
  adminNewUserNotifyMessage,
} from "./adminTelegramBotCopy.js";
import type { Env } from "./env.js";
import { getAdminTelegramBotToken } from "./env.js";
import { normalizeBotLocale, type BotLocale } from "./telegramBotCopy.js";
import { sendTelegramMessageWithToken } from "./telegramBot.js";
import { debugSessionLog } from "./debugSessionLog.js";

export type AdminNotifyTarget = {
  telegramId: number;
  chatId: number;
  locale: BotLocale;
};

export function isAdminBotNotifyEnabled(env: Env): boolean {
  return getAdminTelegramBotToken(env) !== env.TELEGRAM_BOT_TOKEN;
}

export async function getAdminNotifyTargets(db: Db, env: Env): Promise<AdminNotifyTarget[]> {
  const telegramIds = await listAdminOperatorTelegramIds(env, db);
  if (telegramIds.length === 0) return [];

  const rows = await db
    .select({
      telegramId: users.telegramId,
      adminTelegramChatId: profiles.adminTelegramChatId,
      locale: profiles.locale,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.telegramId, telegramIds));

  const byTelegramId = new Map(
    rows.map((r) => [
      Number(r.telegramId),
      {
        chatId: r.adminTelegramChatId != null ? Number(r.adminTelegramChatId) : Number(r.telegramId),
        locale: normalizeBotLocale(r.locale),
      },
    ]),
  );

  return telegramIds.map((telegramId) => {
    const row = byTelegramId.get(telegramId);
    return {
      telegramId,
      chatId: row?.chatId ?? telegramId,
      locale: row?.locale ?? "en",
    };
  });
}

export async function notifyAdminOperators(env: Env, db: Db, text: string): Promise<void> {
  if (!isAdminBotNotifyEnabled(env)) return;

  const botToken = getAdminTelegramBotToken(env);
  const targets = await getAdminNotifyTargets(db, env);
  if (targets.length === 0) return;

  for (const target of targets) {
    const result = await sendTelegramMessageWithToken(botToken, {
      chatId: target.chatId,
      text,
    });
    if (!result.ok) {
      console.warn("[admin-telegram] sendMessage failed", {
        telegramId: target.telegramId,
        chatId: target.chatId,
        error: result.error,
      });
    }
  }
}

export async function saveAdminTelegramChatId(
  db: Db,
  env: Env,
  tg: { id: number; username?: string },
  chatId: number,
): Promise<void> {
  if (!isAdminOperator(env, tg)) return;

  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.telegramId, tg.id))
    .limit(1);
  if (!u) return;

  await db
    .insert(profiles)
    .values({ userId: u.id, adminTelegramChatId: chatId })
    .onConflictDoUpdate({
      target: profiles.userId,
      set: { adminTelegramChatId: chatId },
    });
}

export async function notifyAdminsNewUser(
  env: Env,
  db: Db,
  params: {
    userId: string;
    telegramId: number;
    telegramUsername: string | null;
    createdAt: Date;
  },
): Promise<void> {
  const enabled = isAdminBotNotifyEnabled(env);
  debugSessionLog(
    "adminTelegramNotify.ts:notifyAdminsNewUser",
    "notify_new_user_entry",
    { enabled },
    "E",
  );
  if (!enabled) return;

  const targets = await getAdminNotifyTargets(db, env);
  debugSessionLog(
    "adminTelegramNotify.ts:notifyAdminsNewUser",
    "notify_targets",
    { targetCount: targets.length },
    "E",
  );
  if (targets.length === 0) return;

  const createdAt = params.createdAt.toISOString();
  for (const target of targets) {
    const text = adminNewUserNotifyMessage(target.locale, {
      telegramId: params.telegramId,
      telegramUsername: params.telegramUsername,
      userId: params.userId,
      createdAt,
    });
    const result = await sendTelegramMessageWithToken(getAdminTelegramBotToken(env), {
      chatId: target.chatId,
      text,
    });
    if (!result.ok) {
      debugSessionLog(
        "adminTelegramNotify.ts:notifyAdminsNewUser",
        "notify_send_failed",
        { error: result.error },
        "E",
      );
      console.warn("[admin-telegram] new_user notify failed", {
        telegramId: target.telegramId,
        error: result.error,
      });
    }
  }
}

export async function notifyAdminsDeposit(
  env: Env,
  db: Db,
  params: {
    userId: string;
    telegramId: number;
    telegramUsername: string | null;
    amountUsd: string;
  },
): Promise<void> {
  if (!isAdminBotNotifyEnabled(env)) return;

  const targets = await getAdminNotifyTargets(db, env);
  if (targets.length === 0) return;

  for (const target of targets) {
    const text = adminDepositNotifyMessage(target.locale, {
      telegramId: params.telegramId,
      telegramUsername: params.telegramUsername,
      userId: params.userId,
      amountUsd: params.amountUsd,
    });
    const result = await sendTelegramMessageWithToken(getAdminTelegramBotToken(env), {
      chatId: target.chatId,
      text,
    });
    if (!result.ok) {
      console.warn("[admin-telegram] deposit notify failed", {
        telegramId: target.telegramId,
        error: result.error,
      });
    }
  }
}
