import {
  chainDisplayName,
  formatClosedSegmentBlock,
  type ClosedSegmentDisplay,
} from "./telegramRebalanceDisplay.js";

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
      "Тарифы:",
      "• Free — 10% комиссии с собранных LP-комиссий, 1 слот авторебаланса (бесплатно при регистрации)",
      "• Club — 2% комиссии, 5 слотов — $1 / 31 день с внутреннего счёта",
      "• Unlimited — 1% комиссии, неограниченно слотов — $10 / 31 день с внутреннего счёта",
      "",
      "При повышении тарифа неиспользованные дни текущего плана возвращаются пропорционально на счёт.",
      "Оформить тариф: приложение → Billing.",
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
    "Plans:",
    "• Free — 10% fee on collected LP fees, 1 auto-rebalance slot (included on registration)",
    "• Club — 2% fee, 5 slots — $1 / 31 days from account balance",
    "• Unlimited — 1% fee, unlimited slots — $10 / 31 days from account balance",
    "",
    "When upgrading, unused days of your current paid plan are refunded proportionally to your account balance.",
    "Subscribe in the app → Billing.",
    "",
    "The app is currently in development — expect bugs and UI changes.",
    "",
    "Tap the button below to open the app.",
  ].join("\n");
}

export function rebalanceSuccessMessage(
  locale: BotLocale,
  params: {
    label: string;
    chainId: number;
    nftTokenId: string;
    txHash?: string;
    closedSegment?: ClosedSegmentDisplay | null;
  },
): string {
  const label = params.label;
  const chain = chainDisplayName(params.chainId);
  const nft = params.nftTokenId;
  const txLine = params.txHash ? `\nTx: ${params.txHash}` : "";
  const closedBlock =
    params.closedSegment != null ? formatClosedSegmentBlock(locale, params.closedSegment) : "";
  if (locale === "ru") {
    return `Авторебаланс выполнен успешно.\nПозиция: ${label}\nСеть: ${chain}\nNFT: ${nft}${txLine}${closedBlock}`;
  }
  return `Auto-rebalance completed successfully.\nPosition: ${label}\nChain: ${chain}\nNFT: ${nft}${txLine}${closedBlock}`;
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

export function nftTrackingDriftMessage(
  locale: BotLocale,
  params: {
    label: string;
    chainId: number;
    trackedNftTokenId: string;
    reason: string;
  },
): string {
  const label = params.label;
  const chain = chainDisplayName(params.chainId);
  if (locale === "ru") {
    return [
      "Авторебаланс отключён: приложение не может сопоставить позицию с активным NFT на Uniswap.",
      `Позиция: ${label}`,
      `Сеть: ${chain}`,
      `NFT в базе: #${params.trackedNftTokenId}`,
      "Проверьте позицию в приложении и при необходимости снова включите авторебаланс после Refresh.",
      "",
      "Откройте приложение → Позиции.",
    ].join("\n");
  }
  return [
    "Auto-rebalance was turned off: the app could not match this row to an active funded Uniswap NFT.",
    `Position: ${label}`,
    `Network: ${chain}`,
    `Tracked NFT: #${params.trackedNftTokenId}`,
    "Open the app, run Refresh, and re-enable auto-rebalance when the position looks correct.",
    "",
    "Open the app → Positions.",
  ].join("\n");
}

export function recoveryFailureMessage(
  locale: BotLocale,
  params: {
    label: string;
    chainId: number;
    reason: string;
  },
): string {
  const label = params.label;
  const chain = chainDisplayName(params.chainId);
  const reasonKey = params.reason;
  if (locale === "ru") {
    const reasons: Record<string, string> = {
      insufficient_wallet:
        "В кошельке недостаточно токенов для повторного mint (возможно, вы вывели средства или потратили их на gas).",
      wallet_balance_lagging:
        "Токены после exit ещё не зачислились на кошелёк — попробуйте позже или запустите восстановление вручную.",
      mint_underdeployed: "Mint выполнен с слишком малым объёмом ликвидности.",
      max_attempts:
        "Исчерпаны автоматические попытки восстановления. Запустите «Запустить восстановление» в приложении, когда баланс будет готов.",
      job_dead: "Фоновая задача rebalance завершилась с ошибкой.",
      user_stopped: "Восстановление остановлено вручную.",
    };
    const detail = reasons[reasonKey] ?? reasonKey;
    return [
      "Не удалось пересоздать позицию после авторебаланса.",
      `Позиция: ${label}`,
      `Сеть: ${chain}`,
      detail,
      "",
      "Откройте приложение → Позиции или История цепочки.",
    ].join("\n");
  }
  const reasons: Record<string, string> = {
    insufficient_wallet:
      "Wallet balance is too low to mint again (tokens may have been withdrawn or spent on gas).",
    wallet_balance_lagging:
      "Tokens from exit have not settled in the wallet yet — retry later or use Start recovery in the app.",
    mint_underdeployed: "Mint deployed far less liquidity than expected at close.",
    max_attempts:
      "Automatic recovery attempts are exhausted. Use Start recovery in the app when your wallet is ready.",
    job_dead: "Background rebalance job failed.",
    user_stopped: "Recovery was stopped manually.",
  };
  const detail = reasons[reasonKey] ?? reasonKey;
  return [
    "Could not recreate the position after auto-rebalance.",
    `Position: ${label}`,
    `Chain: ${chain}`,
    detail,
    "",
    "Open the app → Positions or Chain history.",
  ].join("\n");
}
