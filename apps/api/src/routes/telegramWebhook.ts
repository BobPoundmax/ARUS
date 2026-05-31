import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { profiles, users } from "../db/schema.js";
import { notifyAdminsNewUser } from "../lib/adminTelegramNotify.js";
import type { Env } from "../lib/env.js";
import { normalizeBotLocale } from "../lib/telegramBotCopy.js";
import { sendWelcomeToChat } from "../lib/telegramBot.js";
import { saveTelegramChatIdForTelegramUser } from "../lib/telegramNotify.js";
import { syncUserFromTelegramAuth } from "../db/syncUserFromTelegram.js";

type TelegramUpdate = {
  message?: {
    message_id?: number;
    text?: string;
    chat?: { id?: number; type?: string };
    from?: { id?: number; first_name?: string; username?: string };
  };
};

function isStartCommand(text: string | undefined): boolean {
  if (!text) return false;
  const first = text.trim().split(/\s+/)[0] ?? "";
  return first === "/start" || first.startsWith("/start@");
}

export function registerTelegramWebhookRoutes(
  app: FastifyInstance,
  deps: { db: Db; env: Env },
): void {
  const { db, env } = deps;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret) {
    app.log.warn(
      "TELEGRAM_WEBHOOK_SECRET is unset — bot /start and incoming messages are disabled. " +
        "Add it to the API Web Service env, redeploy, then call setWebhook (see docs/TELEGRAM_BOT.md).",
    );
    return;
  }

  app.log.info(
    "Telegram webhook route active at POST /telegram/webhook/<TELEGRAM_WEBHOOK_SECRET>",
  );

  app.post(`/telegram/webhook/${secret}`, async (req, reply) => {
    const update = req.body as TelegramUpdate;
    const msg = update.message;
    const fromId = msg?.from?.id;
    const chatId = msg?.chat?.id;
    const messageText = msg?.text;
    const startCmd = isStartCommand(messageText);

    req.log.info(
      {
        hasMessage: !!msg,
        messageTextPrefix: messageText?.slice(0, 32) ?? null,
        startCmd,
        hasFromId: !!fromId,
        hasChatId: chatId !== undefined,
      },
      "telegram_webhook_update",
    );

    if (!fromId || chatId === undefined) {
      return reply.status(200).send({ ok: true });
    }

    const sync = await syncUserFromTelegramAuth(db, {
      id: fromId,
      username: msg.from?.username,
      first_name: msg.from?.first_name,
    });

    await saveTelegramChatIdForTelegramUser(db, fromId, chatId);

    if (sync.ok && sync.isNew) {
      const newUserId = sync.userId;
      void db
        .select({
          telegramId: users.telegramId,
          telegramUsername: users.telegramUsername,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, newUserId))
        .limit(1)
        .then(([u]) => {
          if (!u) return;
          return notifyAdminsNewUser(env, db, {
            userId: newUserId,
            telegramId: Number(u.telegramId),
            telegramUsername: u.telegramUsername,
            createdAt: u.createdAt,
          });
        })
        .catch((e) => req.log.warn({ err: e, userId: newUserId }, "admin_notify_new_user_failed"));
    }

    if (!startCmd) {
      return reply.status(200).send({ ok: true });
    }

    let locale = "en";
    if (sync.ok) {
      const [p] = await db
        .select({ locale: profiles.locale })
        .from(profiles)
        .where(eq(profiles.userId, sync.userId))
        .limit(1);
      locale = p?.locale ?? "en";
    }

    const botLocale = normalizeBotLocale(locale);
    const result = await sendWelcomeToChat(env, { chatId, locale: botLocale });
    req.log.info(
      { sendOk: result.ok, error: result.ok ? null : result.error },
      "telegram_webhook_welcome_sent",
    );

    if (!result.ok) {
      req.log.warn({ error: result.error, chatId }, "telegram_welcome_failed");
    }

    return reply.status(200).send({ ok: true });
  });
}
