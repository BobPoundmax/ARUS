import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { positionDelegations, wallets } from "../db/schema.js";
import type { Env } from "./env.js";
import { isWcAutoRebalanceEnabledForChain } from "./wcAutoRebalancePolicy.js";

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

export async function positionHasActiveDelegation(db: Db, positionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: positionDelegations.id })
    .from(positionDelegations)
    .where(and(eq(positionDelegations.positionId, positionId), eq(positionDelegations.status, "active")))
    .limit(1);
  return !!row;
}

/** PK wallet or active WC delegation for this position (WC only on allowlisted chains). */
export async function userCanAutoRebalance(
  db: Db,
  env: Env,
  userId: string,
  positionId: string,
  chainId: number,
): Promise<boolean> {
  if (await userHasActivePkWallet(db, userId)) return true;
  if (!isWcAutoRebalanceEnabledForChain(chainId, env)) return false;
  return positionHasActiveDelegation(db, positionId);
}
