import type { Env } from "./env.js";
import { getAdminTelegramBotToken } from "./env.js";
import { adminOpenAppButtonLabel, adminWelcomeMessage } from "./adminTelegramBotCopy.js";
import { PROD_CORS_ORIGINS } from "./prodOrigins.js";
import type { BotLocale } from "./telegramBotCopy.js";
import {
  sendTelegramMessageWithToken,
  webAppOpenKeyboard,
  type SendTelegramMessageResult,
} from "./telegramBot.js";

export function resolveAdminTmaPublicUrl(env: Env): string | null {
  const explicit = process.env.ADMIN_TMA_PUBLIC_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  const origins = env.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
  const admin = origins.find((o) => /admin/i.test(o));
  if (admin) return admin.replace(/\/+$/, "");

  const prodAdmin = PROD_CORS_ORIGINS.find((o) => /admin/i.test(o));
  return prodAdmin?.replace(/\/+$/, "") ?? null;
}

/** Sends admin welcome text; retries without Web App button if Telegram rejects inline keyboard. */
export async function sendAdminWelcomeToChat(
  env: Env,
  params: { chatId: number; locale: BotLocale },
): Promise<SendTelegramMessageResult> {
  const botToken = getAdminTelegramBotToken(env);
  const text = adminWelcomeMessage(params.locale);
  const tmaUrl = resolveAdminTmaPublicUrl(env);
  const buttonLabel = adminOpenAppButtonLabel(params.locale);
  const replyMarkup = tmaUrl ? webAppOpenKeyboard(tmaUrl, params.locale, buttonLabel) : undefined;

  let result = await sendTelegramMessageWithToken(botToken, {
    chatId: params.chatId,
    text,
    replyMarkup,
  });
  if (!result.ok && replyMarkup) {
    result = await sendTelegramMessageWithToken(botToken, { chatId: params.chatId, text });
  }
  return result;
}
