import {
  feeBpsForTier,
  isDowngrade,
  maxSlotsForTier,
  parseSubscriptionTier,
  proratedRefundUsd,
  priceUsdForTier,
  subscriptionExpiresAtFromNow,
  subscriptionPlanCatalog,
  tierRank,
  type PaidSubscriptionTier,
  type SubscriptionTier,
} from "@arus/domain";
import { and, eq, inArray, lte } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { accountLedgerEntries, profiles } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { getUsdCreditBalance } from "./balance.js";

export type SubscriptionProfile = Pick<
  InferSelectModel<typeof profiles>,
  | "subscriptionTier"
  | "subscriptionExpiresAt"
  | "subscriptionAutoRenew"
  | "subscriptionLastPaidUsd"
  | "subscriptionRenewalTier"
>;

export type EffectiveSubscription = {
  tier: SubscriptionTier;
  storedTier: SubscriptionTier;
  expiresAt: string | null;
  autoRenew: boolean;
  renewalTier: SubscriptionTier | null;
  scheduledChange: boolean;
  feeBps: string;
  maxSlots: number | null;
  isActivePaid: boolean;
};

function parseStoredTier(raw: string | null | undefined): SubscriptionTier {
  return parseSubscriptionTier(raw) ?? "free";
}

export function getEffectiveSubscription(
  profile: SubscriptionProfile | null | undefined,
  now: Date = new Date(),
): EffectiveSubscription {
  const storedTier = parseStoredTier(profile?.subscriptionTier);
  const expiresAtDate = profile?.subscriptionExpiresAt ?? null;
  const expiresAt =
    expiresAtDate && !Number.isNaN(expiresAtDate.getTime())
      ? expiresAtDate.toISOString()
      : null;
  const autoRenew = profile?.subscriptionAutoRenew === true;

  const paidActive =
    storedTier !== "free" &&
    expiresAtDate !== null &&
    !Number.isNaN(expiresAtDate.getTime()) &&
    expiresAtDate.getTime() > now.getTime();

  const tier: SubscriptionTier = paidActive ? storedTier : "free";
  const storedRenewalTier = parseSubscriptionTier(profile?.subscriptionRenewalTier) ?? null;
  const renewalTier = paidActive ? storedRenewalTier : null;
  const scheduledChange =
    paidActive && renewalTier !== null && renewalTier !== storedTier;

  return {
    tier,
    storedTier,
    expiresAt: paidActive ? expiresAt : null,
    autoRenew: paidActive ? autoRenew : false,
    renewalTier,
    scheduledChange,
    feeBps: feeBpsForTier(tier).toString(),
    maxSlots: maxSlotsForTier(tier),
    isActivePaid: paidActive,
  };
}

export async function getUserSubscriptionState(
  db: Db,
  userId: string,
  now: Date = new Date(),
): Promise<EffectiveSubscription> {
  const [profile] = await db
    .select({
      subscriptionTier: profiles.subscriptionTier,
      subscriptionExpiresAt: profiles.subscriptionExpiresAt,
      subscriptionAutoRenew: profiles.subscriptionAutoRenew,
      subscriptionLastPaidUsd: profiles.subscriptionLastPaidUsd,
      subscriptionRenewalTier: profiles.subscriptionRenewalTier,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  return getEffectiveSubscription(profile ?? null, now);
}

function refundAmountString(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  return amount.toFixed(8).replace(/\.?0+$/, "") || "0";
}

function purchaseAmountString(tier: PaidSubscriptionTier): string {
  return priceUsdForTier(tier);
}

export class InsufficientCreditForSubscriptionError extends Error {
  readonly code = "insufficient_credit_for_subscription" as const;
  constructor() {
    super("insufficient_credit_for_subscription");
  }
}

export class SubscriptionUpgradeNotAllowedError extends Error {
  readonly code = "subscription_upgrade_not_allowed" as const;
  constructor() {
    super("subscription_upgrade_not_allowed");
  }
}

export class SubscriptionScheduleNotAllowedError extends Error {
  readonly code = "subscription_schedule_not_allowed" as const;
  constructor() {
    super("subscription_schedule_not_allowed");
  }
}

export class SubscriptionNotActiveError extends Error {
  readonly code = "subscription_not_active" as const;
  constructor() {
    super("subscription_not_active");
  }
}

export async function purchaseSubscription(
  db: Db,
  userId: string,
  targetTier: PaidSubscriptionTier,
  now: Date = new Date(),
): Promise<EffectiveSubscription> {
  const [profile] = await db
    .select({
      subscriptionTier: profiles.subscriptionTier,
      subscriptionExpiresAt: profiles.subscriptionExpiresAt,
      subscriptionAutoRenew: profiles.subscriptionAutoRenew,
      subscriptionLastPaidUsd: profiles.subscriptionLastPaidUsd,
      subscriptionRenewalTier: profiles.subscriptionRenewalTier,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);

  const effective = getEffectiveSubscription(profile ?? null, now);
  if (tierRank(targetTier) <= tierRank(effective.tier)) {
    throw new SubscriptionUpgradeNotAllowedError();
  }

  const priceStr = purchaseAmountString(targetTier);
  const priceNum = Number(priceStr);

  let refundNum = 0;
  if (
    effective.isActivePaid &&
    profile?.subscriptionExpiresAt &&
    profile.subscriptionLastPaidUsd
  ) {
    refundNum = proratedRefundUsd(
      String(profile.subscriptionLastPaidUsd),
      profile.subscriptionExpiresAt,
      now,
    );
  }

  const balance = Number(await getUsdCreditBalance(db, userId));
  const netDebit = priceNum - refundNum;
  if (!Number.isFinite(balance) || balance < netDebit) {
    throw new InsufficientCreditForSubscriptionError();
  }

  const expiresAt = subscriptionExpiresAtFromNow(now);
  const purchaseKey = `subscription:purchase:${userId}:${now.getTime()}:${targetTier}`;

  await db.transaction(async (tx) => {
    if (refundNum > 0 && effective.isActivePaid) {
      const refundStr = refundAmountString(refundNum);
      await tx.insert(accountLedgerEntries).values({
        userId,
        amount: refundStr,
        currency: "USD_CREDIT",
        type: "subscription_refund",
        reference: {
          fromTier: effective.tier,
          toTier: targetTier,
          reason: "upgrade_proration",
        },
        idempotencyKey: `${purchaseKey}:refund`,
      });
    }

    await tx.insert(accountLedgerEntries).values({
      userId,
      amount: `-${priceStr}`,
      currency: "USD_CREDIT",
      type: "subscription_purchase",
      reference: {
        tier: targetTier,
        periodDays: 31,
        reason: "purchase",
      },
      idempotencyKey: `${purchaseKey}:debit`,
    });

    await tx
      .insert(profiles)
      .values({
        userId,
        subscriptionTier: targetTier,
        subscriptionExpiresAt: expiresAt,
        subscriptionAutoRenew: true,
        subscriptionLastPaidUsd: priceStr,
        subscriptionRenewalTier: targetTier,
      })
      .onConflictDoUpdate({
        target: profiles.userId,
        set: {
          subscriptionTier: targetTier,
          subscriptionExpiresAt: expiresAt,
          subscriptionAutoRenew: true,
          subscriptionLastPaidUsd: priceStr,
          subscriptionRenewalTier: targetTier,
        },
      });
  });

  return getUserSubscriptionState(db, userId, now);
}

export async function scheduleSubscriptionDowngrade(
  db: Db,
  userId: string,
  targetTier: SubscriptionTier,
  now: Date = new Date(),
): Promise<EffectiveSubscription> {
  const effective = await getUserSubscriptionState(db, userId, now);
  if (!effective.isActivePaid) {
    throw new SubscriptionNotActiveError();
  }
  if (!isDowngrade(effective.storedTier, targetTier)) {
    throw new SubscriptionScheduleNotAllowedError();
  }

  const autoRenew = targetTier !== "free";
  await db
    .update(profiles)
    .set({
      subscriptionRenewalTier: targetTier,
      subscriptionAutoRenew: autoRenew,
    })
    .where(eq(profiles.userId, userId));

  return getUserSubscriptionState(db, userId, now);
}

export async function clearSubscriptionSchedule(
  db: Db,
  userId: string,
  now: Date = new Date(),
): Promise<EffectiveSubscription> {
  const effective = await getUserSubscriptionState(db, userId, now);
  if (!effective.isActivePaid) {
    throw new SubscriptionNotActiveError();
  }

  await db
    .update(profiles)
    .set({
      subscriptionRenewalTier: effective.storedTier,
      subscriptionAutoRenew: true,
    })
    .where(eq(profiles.userId, userId));

  return getUserSubscriptionState(db, userId, now);
}

export async function setSubscriptionAutoRenew(
  db: Db,
  userId: string,
  enabled: boolean,
  now: Date = new Date(),
): Promise<EffectiveSubscription> {
  const effective = await getUserSubscriptionState(db, userId, now);
  if (!effective.isActivePaid) {
    await db
      .insert(profiles)
      .values({ userId, subscriptionAutoRenew: enabled })
      .onConflictDoUpdate({
        target: profiles.userId,
        set: { subscriptionAutoRenew: enabled },
      });
    return getUserSubscriptionState(db, userId, now);
  }

  if (enabled) {
    await db
      .update(profiles)
      .set({
        subscriptionAutoRenew: true,
        subscriptionRenewalTier: effective.scheduledChange
          ? (effective.renewalTier ?? effective.storedTier)
          : effective.storedTier,
      })
      .where(eq(profiles.userId, userId));
  } else {
    await db
      .update(profiles)
      .set({
        subscriptionAutoRenew: false,
        subscriptionRenewalTier: null,
      })
      .where(eq(profiles.userId, userId));
  }

  return getUserSubscriptionState(db, userId, now);
}

async function downgradeToFree(db: Db, userId: string): Promise<void> {
  await db
    .update(profiles)
    .set({
      subscriptionTier: "free",
      subscriptionExpiresAt: null,
      subscriptionAutoRenew: false,
      subscriptionLastPaidUsd: null,
      subscriptionRenewalTier: null,
    })
    .where(eq(profiles.userId, userId));
}

async function renewSubscription(
  db: Db,
  userId: string,
  tier: PaidSubscriptionTier,
  now: Date,
  reason: "auto_renew" | "scheduled_downgrade" = "auto_renew",
): Promise<boolean> {
  const priceStr = purchaseAmountString(tier);
  const priceNum = Number(priceStr);
  const balance = Number(await getUsdCreditBalance(db, userId));
  if (!Number.isFinite(balance) || balance < priceNum) return false;

  const expiresAt = subscriptionExpiresAtFromNow(now);
  const renewKey = `subscription:renew:${userId}:${now.toISOString().slice(0, 10)}:${tier}:${reason}`;

  await db.transaction(async (tx) => {
    await tx.insert(accountLedgerEntries).values({
      userId,
      amount: `-${priceStr}`,
      currency: "USD_CREDIT",
      type: "subscription_purchase",
      reference: {
        tier,
        periodDays: 31,
        reason,
      },
      idempotencyKey: renewKey,
    });

    await tx
      .update(profiles)
      .set({
        subscriptionTier: tier,
        subscriptionExpiresAt: expiresAt,
        subscriptionLastPaidUsd: priceStr,
        subscriptionRenewalTier: tier,
        subscriptionAutoRenew: true,
      })
      .where(eq(profiles.userId, userId));
  });

  return true;
}

/** Process expired subscriptions: auto-renew or downgrade to Free. */
export async function processSubscriptionRenewals(
  db: Db,
  env: Env,
  now: Date = new Date(),
): Promise<{ renewed: number; downgraded: number }> {
  const expired = await db
    .select({
      userId: profiles.userId,
      subscriptionTier: profiles.subscriptionTier,
      subscriptionAutoRenew: profiles.subscriptionAutoRenew,
      subscriptionRenewalTier: profiles.subscriptionRenewalTier,
    })
    .from(profiles)
    .where(
      and(
        lte(profiles.subscriptionExpiresAt, now),
        inArray(profiles.subscriptionTier, ["club", "unlimited"]),
      ),
    );
  let renewed = 0;
  let downgraded = 0;

  for (const row of expired) {
    const storedTier = parseSubscriptionTier(row.subscriptionTier);
    if (storedTier !== "club" && storedTier !== "unlimited") continue;

    const renewalTier =
      parseSubscriptionTier(row.subscriptionRenewalTier) ?? storedTier;

    if (!row.subscriptionAutoRenew || renewalTier === "free") {
      await downgradeToFree(db, row.userId);
      const { enforceAutoRebalanceSlotLimits } = await import("./subscriptionSlots.js");
      await enforceAutoRebalanceSlotLimits(db, env, row.userId);
      downgraded += 1;
      continue;
    }

    if (renewalTier !== "club" && renewalTier !== "unlimited") {
      await downgradeToFree(db, row.userId);
      const { enforceAutoRebalanceSlotLimits } = await import("./subscriptionSlots.js");
      await enforceAutoRebalanceSlotLimits(db, env, row.userId);
      downgraded += 1;
      continue;
    }

    const renewReason =
      tierRank(renewalTier) < tierRank(storedTier) ? "scheduled_downgrade" : "auto_renew";
    const ok = await renewSubscription(db, row.userId, renewalTier, now, renewReason);
    if (ok) {
      renewed += 1;
      if (tierRank(renewalTier) < tierRank(storedTier)) {
        const { enforceAutoRebalanceSlotLimits } = await import("./subscriptionSlots.js");
        await enforceAutoRebalanceSlotLimits(db, env, row.userId);
      }
      continue;
    }

    await downgradeToFree(db, row.userId);
    const { enforceAutoRebalanceSlotLimits } = await import("./subscriptionSlots.js");
    await enforceAutoRebalanceSlotLimits(db, env, row.userId);
    downgraded += 1;
  }

  return { renewed, downgraded };
}

export function feePercentFromFeeBps(feeBps: string): string {
  const n = Number(feeBps);
  if (!Number.isFinite(n)) return "0";
  const pct = n / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace(/\.0$/, "");
}

export function subscriptionApiPayload(
  effective: EffectiveSubscription,
  opts?: { slotsUsed?: number },
): Record<string, unknown> {
  return {
    tier: effective.tier,
    storedTier: effective.storedTier,
    expiresAt: effective.expiresAt,
    autoRenew: effective.autoRenew,
    renewalTier: effective.renewalTier,
    scheduledChange: effective.scheduledChange,
    feeBps: effective.feeBps,
    feePercent: feePercentFromFeeBps(effective.feeBps),
    maxSlots: effective.maxSlots,
    slotsUsed: opts?.slotsUsed ?? 0,
    isActivePaid: effective.isActivePaid,
    plans: subscriptionPlanCatalog(),
  };
}
