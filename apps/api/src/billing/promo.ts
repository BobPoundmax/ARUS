import type { Db } from "../db/client.js";
import { accountLedgerEntries } from "../db/schema.js";

const PROMO_USD = "0.99999999";

/** One-time signup credit; safe to call on every new user row (idempotent). */
export async function grantSignupPromo(db: Db, userId: string): Promise<void> {
  await db
    .insert(accountLedgerEntries)
    .values({
      userId,
      amount: PROMO_USD,
      currency: "USD_CREDIT",
      type: "promo_signup",
      reference: {},
      idempotencyKey: `promo_signup:${userId}`,
    })
    .onConflictDoNothing({ target: accountLedgerEntries.idempotencyKey });
}
