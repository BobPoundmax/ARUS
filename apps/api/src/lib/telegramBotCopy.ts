export type BotLocale = "en" | "ru";

export function normalizeBotLocale(locale: string | null | undefined): BotLocale {
  const l = (locale ?? "en").trim().toLowerCase();
  return l === "ru" ? "ru" : "en";
}

export function welcomeMessage(locale: BotLocale): string {
  if (locale === "ru") {
    return [
      "Добро пожаловать в ARUS.",
      "",
      "Это Telegram Mini App для управления позициями Uniswap v3: синхронизация, ребаланс и сбор комиссий.",
      "",
      "Приложение сейчас в разработке — возможны ошибки и изменения интерфейса.",
      "",
      "Нажмите кнопку ниже, чтобы открыть приложение.",
    ].join("\n");
  }
  return [
    "Welcome to ARUS.",
    "",
    "This Telegram Mini App helps you manage Uniswap v3 positions: sync, rebalance, and collect fees.",
    "",
    "The app is currently in development — expect bugs and UI changes.",
    "",
    "Tap the button below to open the app.",
  ].join("\n");
}

export function rebalanceSuccessMessage(
  locale: BotLocale,
  params: { label: string; chainId: number; nftTokenId: string; txHash?: string },
): string {
  const label = params.label;
  const chain = String(params.chainId);
  const nft = params.nftTokenId;
  const txLine = params.txHash ? `\nTx: ${params.txHash}` : "";
  if (locale === "ru") {
    return `Авторебаланс выполнен успешно.\nПозиция: ${label}\nСеть: ${chain}\nNFT: ${nft}${txLine}`;
  }
  return `Auto-rebalance completed successfully.\nPosition: ${label}\nChain: ${chain}\nNFT: ${nft}${txLine}`;
}

export function insufficientCreditMessage(locale: BotLocale): string {
  if (locale === "ru") {
    return [
      "Баланс USD-кредита нулевой или отрицательный.",
      "",
      "Авторебаланс приостановлен до пополнения. Откройте приложение → Billing и пополните баланс.",
    ].join("\n");
  }
  return [
    "Your USD credit balance is zero or negative.",
    "",
    "Auto-rebalance is paused until you top up. Open the app → Billing to add credit.",
  ].join("\n");
}

export function insufficientCreditForGasMessage(locale: BotLocale): string {
  if (locale === "ru") {
    return [
      "Недостаточно USD-кредита для оплаты газа авторебаланса (WalletConnect).",
      "",
      "Пополните баланс в приложении → Billing и повторите.",
    ].join("\n");
  }
  return [
    "Insufficient USD credit to cover relayer gas for WalletConnect auto-rebalance.",
    "",
    "Top up in the app → Billing and try again.",
  ].join("\n");
}

export function openAppButtonLabel(locale: BotLocale): string {
  return locale === "ru" ? "Открыть ARUS" : "Open ARUS";
}
