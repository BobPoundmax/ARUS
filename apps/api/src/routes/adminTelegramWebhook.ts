import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { getAdminTelegramBotToken } from "../lib/env.js";
import { sendAdminWelcomeToChat } from "../lib/adminTelegramBot.js";
import { saveAdminTelegramChatId } from "../lib/adminTelegramNotify.js";
import { isAdminOperator } from "../admin/isAdminOperator.js";
import { normalizeBotLocale } from "../lib/telegramBotCopy.js";
import { syncUserFromTelegramAuth } from "../db/syncUserFromTelegram.js";
import { debugSessionLog } from "../lib/debugSessionLog.js";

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

export function registerAdminTelegramWebhookRoutes(
  app: FastifyInstance,
  deps: { db: Db; env: Env },
): void {
  const { db, env } = deps;
  const adminToken = getAdminTelegramBotToken(env);
  const tokensEqual = adminToken === env.TELEGRAM_BOT_TOKEN;
  const secret =
    process.env.ADMIN_TELEGRAM_WEBHOOK_SECRET?.trim() ?? process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const hasSecret = !!secret;

  debugSessionLog(
    "adminTelegramWebhook.ts:register",
    "admin_webhook_registration",
    { tokensEqual, hasSecret, routeWillRegister: !tokensEqual && hasSecret },
    "A",
  );

  if (tokensEqual) {
    app.log.info(
      "Admin Telegram webhook skipped — ADMIN_TELEGRAM_BOT_TOKEN equals TELEGRAM_BOT_TOKEN (use main bot /start).",
    );
    return;
  }

  if (!hasSecret) {
    app.log.warn(
      "ADMIN_TELEGRAM_WEBHOOK_SECRET and TELEGRAM_WEBHOOK_SECRET are unset — admin bot /start is disabled. " +
        "Set a secret on the API Web Service, redeploy, then call setWebhook for the admin bot (see docs/TELEGRAM_BOT.md).",
    );
    return;
  }

  app.log.info(
    "Admin Telegram webhook route active at POST /telegram/admin/webhook/<ADMIN_TELEGRAM_WEBHOOK_SECRET or TELEGRAM_WEBHOOK_SECRET>",
  );

  app.post(`/telegram/admin/webhook/${secret}`, async (req, reply) => {
    const update = req.body as TelegramUpdate;
    const msg = update.message;
    const fromId = msg?.from?.id;
    const chatId = msg?.chat?.id;
    const messageText = msg?.text;
    const startCmd = isStartCommand(messageText);

    debugSessionLog(
      "adminTelegramWebhook.ts:handler",
      "webhook_update_received",
      {
        hasMessage: !!msg,
        startCmd,
        hasFromId: !!fromId,
        hasChatId: chatId !== undefined,
        messageTextPrefix: messageText?.slice(0, 16) ?? null,
      },
      "C",
    );

    req.log.info(
      {
        hasMessage: !!msg,
        messageTextPrefix: messageText?.slice(0, 32) ?? null,
        startCmd,
        hasFromId: !!fromId,
        hasChatId: chatId !== undefined,
      },
      "admin_telegram_webhook_update",
    );

    if (!fromId || chatId === undefined) {
      debugSessionLog(
        "adminTelegramWebhook.ts:handler",
        "early_exit_missing_ids",
        { hasFromId: !!fromId, hasChatId: chatId !== undefined },
        "C",
      );
      return reply.status(200).send({ ok: true });
    }

    if (!startCmd) {
      debugSessionLog("adminTelegramWebhook.ts:handler", "early_exit_not_start", { startCmd }, "C");
      return reply.status(200).send({ ok: true });
    }

    const sync = await syncUserFromTelegramAuth(db, {
      id: fromId,
      username: msg.from?.username,
      first_name: msg.from?.first_name,
    });

    let locale = "en";
    if (sync.ok) {
      const [p] = await db
        .select({ locale: profiles.locale })
        .from(profiles)
        .where(eq(profiles.userId, sync.userId))
        .limit(1);
      locale = p?.locale ?? "en";
    }

    if (isAdminOperator(env, { id: fromId, username: msg.from?.username })) {
      await saveAdminTelegramChatId(db, env, { id: fromId, username: msg.from?.username }, chatId);
    }

    const botLocale = normalizeBotLocale(locale);
    const result = await sendAdminWelcomeToChat(env, { chatId, locale: botLocale });
    debugSessionLog(
      "adminTelegramWebhook.ts:handler",
      "welcome_send_result",
      { sendOk: result.ok, error: result.ok ? null : result.error },
      "D",
    );
    req.log.info(
      { sendOk: result.ok, error: result.ok ? null : result.error },
      "admin_telegram_webhook_welcome_sent",
    );

    if (!result.ok) {
      req.log.warn({ error: result.error, chatId }, "admin_telegram_welcome_failed");
    }

    return reply.status(200).send({ ok: true });
  });
}
