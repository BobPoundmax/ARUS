import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { welcomeMessage, normalizeBotLocale } from "../lib/telegramBotCopy.js";
import { resolveTmaPublicUrl, sendTelegramMessage, webAppOpenKeyboard } from "../lib/telegramBot.js";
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
  const t = text.trim();
  return t === "/start" || t.startsWith("/start ");
}

export function registerTelegramWebhookRoutes(
  app: FastifyInstance,
  deps: { db: Db; env: Env },
): void {
  const { db, env } = deps;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret) return;

  app.post(`/telegram/webhook/${secret}`, async (req, reply) => {
    const update = req.body as TelegramUpdate;
    const msg = update.message;
    const fromId = msg?.from?.id;
    const chatId = msg?.chat?.id;
    if (!fromId || chatId === undefined) {
      return reply.status(200).send({ ok: true });
    }

    const sync = await syncUserFromTelegramAuth(db, {
      id: fromId,
      username: msg.from?.username,
      first_name: msg.from?.first_name,
    });
    if (sync.ok) {
      await saveTelegramChatIdForTelegramUser(db, fromId, chatId);
    }

    if (!isStartCommand(msg?.text)) {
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
    const text = welcomeMessage(botLocale);
    const tmaUrl = resolveTmaPublicUrl(env);
    const replyMarkup = tmaUrl ? webAppOpenKeyboard(tmaUrl, botLocale) : undefined;

    const result = await sendTelegramMessage(env, {
      chatId,
      text,
      replyMarkup,
    });
    if (!result.ok) {
      req.log.warn({ error: result.error, chatId }, "telegram_welcome_failed");
    }

    return reply.status(200).send({ ok: true });
  });
}
