import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { wallets } from "../db/schema.js";
import type { Env } from "./env.js";
import {
  isWcAutoRebalanceEnabledForChain,
  WC_AUTO_REBALANCE_UNAVAILABLE,
} from "./wcAutoRebalancePolicy.js";

export type WcAutoRebalanceGuardResult = { ok: true } | { ok: false; error: typeof WC_AUTO_REBALANCE_UNAVAILABLE };

/** Block WC delegation / auto-enable when chain is not in WC_AUTO_REBALANCE_CHAIN_IDS. */
export async function assertWcAutoRebalanceAllowed(
  db: Db,
  env: Env,
  userId: string,
  chainId: number,
): Promise<WcAutoRebalanceGuardResult> {
  const [w] = await db
    .select({ mode: wallets.mode })
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w || w.mode !== "wc") return { ok: true };
  if (!isWcAutoRebalanceEnabledForChain(chainId, env)) {
    return { ok: false, error: WC_AUTO_REBALANCE_UNAVAILABLE };
  }
  return { ok: true };
}
