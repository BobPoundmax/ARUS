import { eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import { creditBalanceIsZeroOrNegative } from "./platformFee.js";
import { getUsdCreditBalance } from "./balance.js";

export type BillingCreditPauseRefresh = {
  paused: boolean;
  becamePaused: boolean;
  becameActive: boolean;
};

export async function isUserBillingCreditPaused(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ billingCreditPaused: profiles.billingCreditPaused })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  return row?.billingCreditPaused === true;
}

/** Users with billing_credit_paused=true among the given ids. */
export async function getBillingPausedUserIdSet(db: Db, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const unique = [...new Set(userIds)];
  const rows = await db
    .select({ userId: profiles.userId, billingCreditPaused: profiles.billingCreditPaused })
    .from(profiles)
    .where(inArray(profiles.userId, unique));
  const paused = new Set<string>();
  for (const r of rows) {
    if (r.billingCreditPaused) paused.add(r.userId);
  }
  return paused;
}

/** Sync profiles.billing_credit_paused from current USD credit balance. */
export async function refreshBillingCreditPaused(
  db: Db,
  userId: string,
): Promise<BillingCreditPauseRefresh> {
  const balance = await getUsdCreditBalance(db, userId);
  const shouldPause = creditBalanceIsZeroOrNegative(balance);

  const [row] = await db
    .select({ billingCreditPaused: profiles.billingCreditPaused })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);

  const wasPaused = row?.billingCreditPaused === true;

  if (!row) {
    await db.insert(profiles).values({ userId, billingCreditPaused: shouldPause });
    return {
      paused: shouldPause,
      becamePaused: shouldPause,
      becameActive: false,
    };
  }

  if (wasPaused === shouldPause) {
    return { paused: shouldPause, becamePaused: false, becameActive: false };
  }

  await db
    .update(profiles)
    .set({ billingCreditPaused: shouldPause })
    .where(eq(profiles.userId, userId));

  return {
    paused: shouldPause,
    becamePaused: !wasPaused && shouldPause,
    becameActive: wasPaused && !shouldPause,
  };
}
