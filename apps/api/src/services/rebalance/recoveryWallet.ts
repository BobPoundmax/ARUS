import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { wallets } from "../../db/schema.js";
import { readWalletTokenBalances } from "../uniswap/rebalanceCalls.js";

/** ERC-20 balances on the user's executor for recovery tail preflight. */
export async function fetchRecoveryWalletBalances(
  db: Db,
  env: Env,
  params: {
    userId: string;
    chainId: number;
    syncSnapshot: Record<string, unknown> | null;
  },
): Promise<{ balance0: bigint; balance1: bigint } | undefined> {
  const token0 = params.syncSnapshot?.token0;
  const token1 = params.syncSnapshot?.token1;
  if (typeof token0 !== "string" || typeof token1 !== "string") return undefined;

  const [w] = await db
    .select({ executorAddress: wallets.executorAddress })
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w?.executorAddress) return undefined;

  try {
    const client = getPublicClient(params.chainId, env);
    return await readWalletTokenBalances(
      client,
      token0 as `0x${string}`,
      token1 as `0x${string}`,
      w.executorAddress as `0x${string}`,
    );
  } catch {
    return undefined;
  }
}
