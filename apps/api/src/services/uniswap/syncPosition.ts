import { eq, type InferSelectModel } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { positions } from "../../db/schema.js";
import { isBurnedPositionReadError } from "./positionStatus.js";
import { readPositionSnapshot } from "./readPosition.js";

export async function syncPositionFromChain(
  db: Db,
  env: Env,
  row: InferSelectModel<typeof positions>,
): Promise<void> {
  const client = getPublicClient(row.chainId, env);
  const tokenId = BigInt(row.nftTokenId);
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "c8c8f8" },
    body: JSON.stringify({
      sessionId: "c8c8f8",
      location: "syncPosition.ts:entry",
      message: "sync_start",
      data: {
        hypothesisId: "C",
        positionId: row.id,
        chainId: row.chainId,
        nftTokenId: row.nftTokenId,
        status: row.status,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  let snap;
  try {
    snap = await readPositionSnapshot(client, row.chainId, tokenId);
  } catch (error) {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "c8c8f8" },
      body: JSON.stringify({
        sessionId: "c8c8f8",
        location: "syncPosition.ts:read_error",
        message: "readPositionSnapshot_failed",
        data: {
          hypothesisId: "C",
          positionId: row.id,
          nftTokenId: row.nftTokenId,
          burned: isBurnedPositionReadError(error),
          errMsg: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    if (isBurnedPositionReadError(error)) {
      await db
        .update(positions)
        .set({ status: "closed" })
        .where(eq(positions.id, row.id));
      return;
    }
    throw error;
  }
  const prev =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : {};
  const syncSnapshot = {
    syncedAt: new Date().toISOString(),
    token0: snap.token0,
    token1: snap.token1,
    fee: snap.fee,
    tickLower: snap.tickLower,
    tickUpper: snap.tickUpper,
    liquidity: snap.liquidity,
    tokensOwed0: snap.tokensOwed0,
    tokensOwed1: snap.tokensOwed1,
    uncollectedFees0: snap.uncollectedFees0,
    uncollectedFees1: snap.uncollectedFees1,
    sqrtPriceX96: snap.sqrtPriceX96,
    poolTick: snap.poolTick,
    tickSpacing: snap.tickSpacing,
    poolLiquidity: snap.poolLiquidity,
    amount0: snap.amount0,
    amount1: snap.amount1,
  };
  await db
    .update(positions)
    .set({
      poolAddress: snap.poolAddress ?? null,
      automation: { ...prev, syncSnapshot },
    })
    .where(eq(positions.id, row.id));
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "c8c8f8" },
    body: JSON.stringify({
      sessionId: "c8c8f8",
      location: "syncPosition.ts:success",
      message: "sync_ok",
      data: {
        hypothesisId: "D",
        positionId: row.id,
        nftTokenId: row.nftTokenId,
        hadAutoRebalance: typeof prev.autoRebalance === "object" && prev.autoRebalance !== null,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
}
