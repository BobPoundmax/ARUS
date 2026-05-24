import { and, eq, isNull } from "drizzle-orm";
import type { Hex } from "viem";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { positionDelegations, positions } from "../../db/schema.js";
import { rotateDelegateTokenId } from "../delegation/executeDelegateRebalance.js";
import { extractMintedNpmTokenId } from "./mintFromReceipt.js";
import { parseMintedNpmTokenIdFromReceipt } from "./mintReceipt.js";

export type ApplyRebalanceMintResult = {
  updated: boolean;
  newNftTokenId: string | null;
};

/**
 * After a rebalance mint tx, parse receipt, update positions.nftTokenId, and rotate WC delegation if active.
 */
export async function applyRebalanceMintTokenIdUpdate(
  db: Db,
  env: Env,
  params: {
    positionId: string;
    chainId: number;
    oldNftTokenId: string;
    lastTxHash: string;
    executorAddress: `0x${string}`;
  },
): Promise<ApplyRebalanceMintResult> {
  const txHash = params.lastTxHash as Hex;
  const client = getPublicClient(params.chainId, env);

  let newTok: bigint | null = null;
  try {
    newTok = await extractMintedNpmTokenId(
      client,
      params.chainId,
      txHash,
      params.executorAddress,
    );
  } catch {
    /* fall through to receipt parse */
  }

  if (newTok === null) {
    try {
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      if (receipt) {
        newTok = parseMintedNpmTokenIdFromReceipt(params.chainId, receipt);
      }
    } catch {
      return { updated: false, newNftTokenId: null };
    }
  }

  if (newTok === null || newTok.toString() === params.oldNftTokenId) {
    return { updated: false, newNftTokenId: newTok?.toString() ?? null };
  }

  const newId = newTok.toString();
  await db
    .update(positions)
    .set({ nftTokenId: newId })
    .where(eq(positions.id, params.positionId));

  const [delegationRow] = await db
    .select()
    .from(positionDelegations)
    .where(
      and(
        eq(positionDelegations.positionId, params.positionId),
        eq(positionDelegations.status, "active"),
        isNull(positionDelegations.revokedAt),
      ),
    )
    .limit(1);

  if (delegationRow) {
    try {
      await rotateDelegateTokenId(env, {
        chainId: params.chainId,
        delegateAddress: delegationRow.delegateAddress as `0x${string}`,
        onChainDelegationId: BigInt(delegationRow.onChainDelegationId),
        newTokenId: newTok,
      });
      await db
        .update(positionDelegations)
        .set({ nftTokenId: newId })
        .where(eq(positionDelegations.id, delegationRow.id));
    } catch {
      /* nftTokenId on position updated; delegation rotation is best-effort */
    }
  }

  return { updated: true, newNftTokenId: newId };
}
