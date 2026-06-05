import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { positions, profiles, users } from "../db/schema.js";
import type { Env } from "./env.js";
import {
  insufficientCreditForGasMessage,
  insufficientCreditMessage,
  normalizeBotLocale,
  rebalanceSuccessMessage,
  recoveryFailureMessage,
  nftTrackingDriftMessage,
  type BotLocale,
} from "./telegramBotCopy.js";
import type { RecoveryFailureReason } from "../services/rebalance/rebalanceRecovery.js";
import {
  markRecoveryNotified,
  shouldNotifyRecoveryFailure,
} from "../services/rebalance/rebalanceRecovery.js";
import {
  markNftTrackingDriftNotified,
  shouldNotifyNftTrackingDrift,
} from "../services/rebalance/positionNftTracking.js";
import { extractClosedSegmentForNft, extractLastClosedSegment } from "./telegramRebalanceDisplay.js";
import { resolveTmaPublicUrl, sendTelegramMessage, webAppOpenKeyboard } from "./telegramBot.js";

export type TelegramNotifyContext = {
  chatId: number;
  locale: BotLocale;
};

export async function getTelegramNotifyContext(
  db: Db,
  userId: string,
): Promise<TelegramNotifyContext | null> {
  const [row] = await db
    .select({
      telegramChatId: profiles.telegramChatId,
      locale: profiles.locale,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  if (!row?.telegramChatId) return null;
  return {
    chatId: Number(row.telegramChatId),
    locale: normalizeBotLocale(row.locale),
  };
}

async function sendToUser(
  env: Env,
  ctx: TelegramNotifyContext,
  userId: string,
  text: string,
): Promise<void> {
  const tmaUrl = resolveTmaPublicUrl(env);
  const replyMarkup = tmaUrl ? webAppOpenKeyboard(tmaUrl, ctx.locale) : undefined;
  const result = await sendTelegramMessage(env, {
    chatId: ctx.chatId,
    text,
    replyMarkup,
  });
  if (!result.ok) {
    console.warn("[telegram] sendMessage failed", { userId, error: result.error });
  }
}

export async function notifyRebalanceSuccess(
  env: Env,
  db: Db,
  params: {
    userId: string;
    label: string | null;
    chainId: number;
    nftTokenId: string;
    txHash?: string;
    automation?: unknown;
    /** Recovery: show metrics for the segment that was reopened, not an older closed one. */
    closedSegmentNftTokenId?: string;
  },
): Promise<void> {
  const ctx = await getTelegramNotifyContext(db, params.userId);
  if (!ctx) return;
  const label = params.label?.trim() || `#${params.nftTokenId}`;
  const closedSegment =
    (params.closedSegmentNftTokenId
      ? extractClosedSegmentForNft(params.automation, params.closedSegmentNftTokenId)
      : null) ?? extractLastClosedSegment(params.automation);
  const text = rebalanceSuccessMessage(ctx.locale, {
    label,
    chainId: params.chainId,
    nftTokenId: params.nftTokenId,
    txHash: params.txHash,
    closedSegment,
  });
  await sendToUser(env, ctx, params.userId, text);
}

export async function notifyInsufficientCredit(env: Env, db: Db, userId: string): Promise<void> {
  const ctx = await getTelegramNotifyContext(db, userId);
  if (!ctx) return;
  await sendToUser(env, ctx, userId, insufficientCreditMessage(ctx.locale));
}

export async function notifyInsufficientCreditForGas(
  env: Env,
  db: Db,
  userId: string,
): Promise<void> {
  const ctx = await getTelegramNotifyContext(db, userId);
  if (!ctx) return;
  await sendToUser(env, ctx, userId, insufficientCreditForGasMessage(ctx.locale));
}

export async function notifyNftTrackingDrift(
  env: Env,
  db: Db,
  params: {
    userId: string;
    positionId: string;
    label: string | null;
    chainId: number;
    trackedNftTokenId: string;
    reason: string;
    automation: Record<string, unknown>;
  },
): Promise<boolean> {
  if (!shouldNotifyNftTrackingDrift(params.automation)) return false;
  const ctx = await getTelegramNotifyContext(db, params.userId);
  if (!ctx) return false;
  const label = params.label?.trim() || `#${params.trackedNftTokenId}`;
  const text = nftTrackingDriftMessage(ctx.locale, {
    label,
    chainId: params.chainId,
    trackedNftTokenId: params.trackedNftTokenId,
    reason: params.reason,
  });
  await sendToUser(env, ctx, params.userId, text);
  await db
    .update(positions)
    .set({ automation: markNftTrackingDriftNotified(params.automation) })
    .where(eq(positions.id, params.positionId));
  return true;
}

export async function notifyRecoveryFailure(
  env: Env,
  db: Db,
  params: {
    userId: string;
    positionId: string;
    label: string | null;
    chainId: number;
    reason: RecoveryFailureReason;
    automation: Record<string, unknown>;
  },
): Promise<boolean> {
  if (!shouldNotifyRecoveryFailure(params.automation)) return false;
  const ctx = await getTelegramNotifyContext(db, params.userId);
  if (!ctx) return false;
  const label = params.label?.trim() || params.positionId.slice(0, 8);
  const text = recoveryFailureMessage(ctx.locale, {
    label,
    chainId: params.chainId,
    reason: params.reason,
  });
  await sendToUser(env, ctx, params.userId, text);
  await db
    .update(positions)
    .set({ automation: markRecoveryNotified(params.automation) })
    .where(eq(positions.id, params.positionId));
  return true;
}

export async function saveTelegramChatIdForTelegramUser(
  db: Db,
  telegramUserId: number,
  chatId: number,
): Promise<string | null> {
  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.telegramId, telegramUserId))
    .limit(1);
  if (!u) return null;

  await db
    .insert(profiles)
    .values({ userId: u.id, telegramChatId: chatId })
    .onConflictDoUpdate({
      target: profiles.userId,
      set: { telegramChatId: chatId },
    });
  return u.id;
}
