import { AUTO_REBALANCE_FALLBACK_BUFFER_TICKS } from "@arus/domain";
import { and, eq } from "drizzle-orm";
import type { PublicClient, Hex } from "viem";
import type { Db } from "../../db/client.js";
import { positions } from "../../db/schema.js";
import {
  automationAfterDiscoverSurfaceOwnedFundedNft,
  onchainValueFromSnapshot,
  shouldDiscoverSurfaceOwnedFundedNftRow,
} from "../rebalance/rebalanceRecovery.js";
import { extractMintedNpmTokenId } from "./mintFromReceipt.js";
import { readPositionSnapshot } from "./readPosition.js";

export type ImportFreshMintResult = {
  mintedNftTokenId: string | null;
  importedPositionId: string | null;
  positionsInserted: number;
  positionsReopened: number;
};

function buildFreshMintAutomation(
  snapshot: {
    poolTick: number | null;
    tickLower: number;
    tickUpper: number;
  },
  userBufferTicks?: number,
): Record<string, unknown> | undefined {
  if (snapshot.poolTick === null) return undefined;
  const bufferTicks =
    userBufferTicks !== undefined &&
    Number.isInteger(userBufferTicks) &&
    userBufferTicks >= 0
      ? userBufferTicks
      : AUTO_REBALANCE_FALLBACK_BUFFER_TICKS;
  return {
    arusMintAutoDefaults: {
      ticksBelowPrice: Math.max(0, snapshot.poolTick - snapshot.tickLower),
      ticksAbovePrice: Math.max(0, snapshot.tickUpper - snapshot.poolTick),
      bufferTicks,
    },
  };
}

/**
 * Fast-path import for a single NFT minted in `lastMintTxHash`.
 * Avoids full wallet NFT enumeration used by general discover.
 */
export async function importFreshMintPosition(params: {
  db: Db;
  client: PublicClient;
  userId: string;
  chainId: number;
  executorAddress: `0x${string}`;
  lastMintTxHash: Hex;
  mintAutomationDefaults?: { bufferTicks?: number };
}): Promise<ImportFreshMintResult> {
  const empty: ImportFreshMintResult = {
    mintedNftTokenId: null,
    importedPositionId: null,
    positionsInserted: 0,
    positionsReopened: 0,
  };

  let mintedTokenId: bigint | null = null;
  try {
    mintedTokenId = await extractMintedNpmTokenId(
      params.client,
      params.chainId,
      params.lastMintTxHash,
      params.executorAddress,
    );
  } catch {
    return empty;
  }
  if (mintedTokenId === null) return empty;

  const nftTokenId = mintedTokenId.toString();
  const [existing] = await params.db
    .select({
      id: positions.id,
      status: positions.status,
      automation: positions.automation,
    })
    .from(positions)
    .where(
      and(
        eq(positions.userId, params.userId),
        eq(positions.chainId, params.chainId),
        eq(positions.nftTokenId, nftTokenId),
      ),
    )
    .limit(1);

  if (existing) {
    const st = existing.status.trim().toLowerCase();
    if (st !== "archived" && st !== "closed" && st !== "inactive") {
      return {
        mintedNftTokenId: nftTokenId,
        importedPositionId: existing.id,
        positionsInserted: 0,
        positionsReopened: 0,
      };
    }

    let onchainLiquidity = 0n;
    let snapshot: Awaited<ReturnType<typeof readPositionSnapshot>> | null = null;
    try {
      snapshot = await readPositionSnapshot(params.client, params.chainId, mintedTokenId);
      onchainLiquidity = BigInt(snapshot.liquidity);
    } catch {
      onchainLiquidity = 0n;
    }
    const onchain = snapshot
      ? onchainValueFromSnapshot(snapshot)
      : { liquidity: onchainLiquidity, owed0: 0n, owed1: 0n };

    const shouldReopen = shouldDiscoverSurfaceOwnedFundedNftRow(
      st,
      existing.automation,
      onchain,
    );
    if (!shouldReopen) {
      return { mintedNftTokenId: nftTokenId, importedPositionId: null, positionsInserted: 0, positionsReopened: 0 };
    }

    let automation =
      existing.automation && typeof existing.automation === "object"
        ? automationAfterDiscoverSurfaceOwnedFundedNft(
            existing.automation as Record<string, unknown>,
          )
        : {};
    if (snapshot?.poolTick !== null && snapshot?.poolTick !== undefined) {
      const mintDefaults = buildFreshMintAutomation(snapshot, params.mintAutomationDefaults?.bufferTicks);
      if (mintDefaults) {
        automation = { ...automation, ...mintDefaults };
      }
    }

    await params.db
      .update(positions)
      .set({ status: "active", automation })
      .where(eq(positions.id, existing.id));

    return {
      mintedNftTokenId: nftTokenId,
      importedPositionId: existing.id,
      positionsInserted: 0,
      positionsReopened: 1,
    };
  }

  let snapshot: Awaited<ReturnType<typeof readPositionSnapshot>> | null = null;
  try {
    snapshot = await readPositionSnapshot(params.client, params.chainId, mintedTokenId);
  } catch {
    snapshot = null;
  }
  if (snapshot !== null && snapshot.liquidity === "0") {
    return { mintedNftTokenId: nftTokenId, importedPositionId: null, positionsInserted: 0, positionsReopened: 0 };
  }

  const automation = snapshot
    ? buildFreshMintAutomation(snapshot, params.mintAutomationDefaults?.bufferTicks)
    : undefined;
  const [inserted] = await params.db
    .insert(positions)
    .values({
      userId: params.userId,
      chainId: params.chainId,
      nftTokenId,
      label: "",
      ...(automation ? { automation } : {}),
    })
    .returning({ id: positions.id });

  return {
    mintedNftTokenId: nftTokenId,
    importedPositionId: inserted?.id ?? null,
    positionsInserted: inserted ? 1 : 0,
    positionsReopened: 0,
  };
}
