import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { wallets } from "../db/schema.js";

/** Latest non-revoked wallet must be PK with ciphertext for server-side auto-rebalance. */
export async function userHasActivePkWallet(db: Db, userId: string): Promise<boolean> {
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  return !!(w && w.mode === "pk" && w.encPayload);
}
