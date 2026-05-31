import { type BotLocale } from "./telegramBotCopy.js";

export function adminWelcomeMessage(locale: BotLocale): string {
  if (locale === "ru") {
    return [
      "Добро пожаловать в ARUS Admin.",
      "",
      "Панель оператора: пользователи, балансы USD-кредита, баны, история позиций и цепочек ребаланса.",
      "",
      "Доступ только для операторов из allowlist. Остальным при открытии приложения показывается заглушка.",
      "",
      "Нажмите кнопку ниже, чтобы открыть админ-панель.",
    ].join("\n");
  }
  return [
    "Welcome to ARUS Admin.",
    "",
    "Operator panel: users, USD credit balances, bans, position and rebalance chain history.",
    "",
    "Access is limited to allowlisted operators. Others see a decoy screen when opening the app.",
    "",
    "Tap the button below to open the admin panel.",
  ].join("\n");
}

export function adminOpenAppButtonLabel(locale: BotLocale): string {
  return locale === "ru" ? "Открыть админ-панель" : "Open admin panel";
}

export function adminNewUserNotifyMessage(
  locale: BotLocale,
  params: {
    telegramId: number;
    telegramUsername: string | null;
    userId: string;
    createdAt: string;
  },
): string {
  const handle = params.telegramUsername ? `@${params.telegramUsername}` : "—";
  if (locale === "ru") {
    return [
      "Новый пользователь ARUS",
      "",
      `Telegram: ${handle} (id ${params.telegramId})`,
      `User ID: ${params.userId}`,
      `Регистрация: ${params.createdAt}`,
    ].join("\n");
  }
  return [
    "New ARUS user",
    "",
    `Telegram: ${handle} (id ${params.telegramId})`,
    `User ID: ${params.userId}`,
    `Registered: ${params.createdAt}`,
  ].join("\n");
}

export function adminDepositNotifyMessage(
  locale: BotLocale,
  params: {
    telegramId: number;
    telegramUsername: string | null;
    userId: string;
    amountUsd: string;
  },
): string {
  const handle = params.telegramUsername ? `@${params.telegramUsername}` : "—";
  const amount = formatNotifyUsd(params.amountUsd);
  if (locale === "ru") {
    return [
      "Пополнение баланса",
      "",
      `Пользователь: ${handle} (id ${params.telegramId})`,
      `User ID: ${params.userId}`,
      `Зачислено: +${amount} USD credit`,
    ].join("\n");
  }
  return [
    "Balance top-up",
    "",
    `User: ${handle} (id ${params.telegramId})`,
    `User ID: ${params.userId}`,
    `Credited: +${amount} USD credit`,
  ].join("\n");
}

function formatNotifyUsd(amount: string): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return amount;
  return n.toFixed(2);
}
