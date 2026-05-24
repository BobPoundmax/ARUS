import { getAddress } from "viem";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { positions } from "../../db/schema.js";
import { eq } from "drizzle-orm";
import { readPositionSnapshot } from "./readPosition.js";
import { getPublicClient } from "../../lib/rpc.js";
import {
  getInFlightRebalancePositionIds,
  isRebalanceInFlightAutomation,
} from "../rebalance/rebalanceInFlight.js";

type ExistingRow = {
  id: string;
  nftTokenId: string;
  status: string;
  automation: unknown;
};

function poolKeyFromSync(sync: Record<string, unknown> | null): string | null {
  if (!sync) return null;
  const t0 = typeof sync.token0 === "string" ? sync.token0 : null;
  const t1 = typeof sync.token1 === "string" ? sync.token1 : null;
  const fee = sync.fee;
  if (!t0 || !t1 || typeof fee !== "number") return null;
  try {
    const a0 = getAddress(t0).toLowerCase();
    const a1 = getAddress(t1).toLowerCase();
    const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
    return `${lo}:${hi}:${fee}`;
  } catch {
    return null;
  }
}

export function filterDiscoverCloseCandidates(
  existingRows: ExistingRow[],
  ownedTokenIds: ReadonlySet<string>,
  inFlightIds: ReadonlySet<string>,
): string[] {
  const idsToClose: string[] = [];
  for (const row of existingRows) {
    if (row.status.trim().toLowerCase() === "closed") continue;
    if (inFlightIds.has(row.id)) continue;
    if (isRebalanceInFlightAutomation(row.automation)) continue;
    if (!ownedTokenIds.has(row.nftTokenId)) {
      idsToClose.push(row.id);
    }
  }
  return idsToClose;
}

/** Match a newly owned NFT to an in-flight rebalance row by pool (token0/token1/fee). */
export async function findInFlightRebalanceRowForMint(
  db: Db,
  env: Env,
  params: {
    userId: string;
    chainId: number;
    newNftTokenId: bigint;
    inFlightIds: ReadonlySet<string>;
    existingRows: ExistingRow[];
  },
): Promise<{ positionId: string; oldNftTokenId: string } | null> {
  if (params.inFlightIds.size === 0) return null;

  const client = getPublicClient(params.chainId, env);
  let newSnap;
  try {
    newSnap = await readPositionSnapshot(client, params.chainId, params.newNftTokenId);
  } catch {
    return null;
  }
  const newPoolKey = poolKeyFromSync({
    token0: newSnap.token0,
    token1: newSnap.token1,
    fee: newSnap.fee,
  });
  if (!newPoolKey) return null;

  for (const row of params.existingRows) {
    if (!params.inFlightIds.has(row.id)) continue;
    const automation =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : null;
    const sync =
      automation?.syncSnapshot && typeof automation.syncSnapshot === "object"
        ? (automation.syncSnapshot as Record<string, unknown>)
        : null;
    const rowPoolKey = poolKeyFromSync(sync);
    if (rowPoolKey === newPoolKey) {
      return { positionId: row.id, oldNftTokenId: row.nftTokenId };
    }
  }
  return null;
}

export async function reassignNftToPosition(
  db: Db,
  positionId: string,
  newNftTokenId: string,
): Promise<void> {
  await db
    .update(positions)
    .set({ nftTokenId: newNftTokenId, status: "active" })
    .where(eq(positions.id, positionId));
}
