import type { Env } from "./env.js";
import { openAppButtonLabel, welcomeMessage, type BotLocale } from "./telegramBotCopy.js";

export type TelegramInlineKeyboard = {
  inline_keyboard: Array<Array<{ text: string; web_app?: { url: string }; url?: string }>>;
};

export type SendTelegramMessageParams = {
  chatId: number;
  text: string;
  replyMarkup?: TelegramInlineKeyboard;
};

export type SendTelegramMessageResult = { ok: true } | { ok: false; error: string };

export async function sendTelegramMessageWithToken(
  botToken: string,
  params: SendTelegramMessageParams,
): Promise<SendTelegramMessageResult> {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const body: Record<string, unknown> = {
    chat_id: params.chatId,
    text: params.text,
    disable_web_page_preview: true,
  };
  if (params.replyMarkup) body.reply_markup = params.replyMarkup;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { ok?: boolean; description?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description ?? `http_${res.status}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function sendTelegramMessage(
  env: Env,
  params: SendTelegramMessageParams,
): Promise<SendTelegramMessageResult> {
  return sendTelegramMessageWithToken(env.TELEGRAM_BOT_TOKEN, params);
}

export function webAppOpenKeyboard(
  tmaUrl: string,
  locale: BotLocale,
  buttonLabel?: string,
): TelegramInlineKeyboard {
  return {
    inline_keyboard: [[{ text: buttonLabel ?? openAppButtonLabel(locale), web_app: { url: tmaUrl } }]],
  };
}

export function resolveTmaPublicUrl(env: Env): string | null {
  const explicit = process.env.TMA_PUBLIC_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  const origins = env.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
  const main = origins.find((o) => !/admin/i.test(o));
  return main ? main.replace(/\/+$/, "") : origins[0]?.replace(/\/+$/, "") ?? null;
}

/** Sends welcome text; retries without Web App button if Telegram rejects inline keyboard. */
export async function sendWelcomeToChat(
  env: Env,
  params: { chatId: number; locale: BotLocale },
): Promise<SendTelegramMessageResult> {
  const text = welcomeMessage(params.locale);
  const tmaUrl = resolveTmaPublicUrl(env);
  const replyMarkup = tmaUrl ? webAppOpenKeyboard(tmaUrl, params.locale) : undefined;

  let result = await sendTelegramMessage(env, { chatId: params.chatId, text, replyMarkup });
  if (!result.ok && replyMarkup) {
    result = await sendTelegramMessage(env, { chatId: params.chatId, text });
  }
  return result;
}
