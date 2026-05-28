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
