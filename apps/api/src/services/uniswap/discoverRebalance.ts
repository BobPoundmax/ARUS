import { getAddress } from "viem";
import type { Db } from "../../db/client.js";
import type { Env } from "../../lib/env.js";
import { positions } from "../../db/schema.js";
import { eq } from "drizzle-orm";
import { readPositionSnapshot } from "./readPosition.js";
import { getPublicClient } from "../../lib/rpc.js";
import {
  isRebalanceInFlightAutomation,
} from "../rebalance/rebalanceInFlight.js";
import {
  isDiscoverProtectedOrphan,
  isPositionLifecycleTerminated,
  positionHasAutoRebalanceEnabled,
} from "../rebalance/rebalanceRecovery.js";

export type DiscoverExistingRow = {
  id: string;
  nftTokenId: string;
  status: string;
  automation: unknown;
  createdAt?: Date | string | null;
};

export function poolKeyFromSync(sync: Record<string, unknown> | null): string | null {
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

function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  if (!automation || typeof automation !== "object") return null;
  const sync = (automation as Record<string, unknown>).syncSnapshot;
  return sync && typeof sync === "object" ? (sync as Record<string, unknown>) : null;
}

function rowCreatedAtMs(row: DiscoverExistingRow): number {
  if (!row.createdAt) return 0;
  if (row.createdAt instanceof Date) return row.createdAt.getTime();
  const parsed = Date.parse(String(row.createdAt));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Prefer in-flight / recovering rows, then newest createdAt. */
export function pickOrphanRebalanceRowForPool(
  newPoolKey: string,
  newNftTokenId: string,
  existingRows: DiscoverExistingRow[],
  inFlightIds: ReadonlySet<string>,
): { positionId: string; oldNftTokenId: string } | null {
  type Scored = { row: DiscoverExistingRow; score: number; createdAtMs: number };
  const scored: Scored[] = [];

  for (const row of existingRows) {
    if (row.nftTokenId === newNftTokenId) continue;
    if (isPositionLifecycleTerminated(row.status, row.automation)) continue;
    if (!positionHasAutoRebalanceEnabled(row.automation)) continue;
    const sync = syncSnapshotFromAutomation(row.automation);
    const rowPoolKey = poolKeyFromSync(sync);
    if (rowPoolKey !== newPoolKey) continue;

    let score = 0;
    if (inFlightIds.has(row.id)) score += 100;
    if (isRebalanceInFlightAutomation(row.automation)) score += 50;
    if (row.status.trim().toLowerCase() === "closed") score += 10;
    scored.push({ row, score, createdAtMs: rowCreatedAtMs(row) });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score || b.createdAtMs - a.createdAtMs);
  const best = scored[0]!.row;
  return { positionId: best.id, oldNftTokenId: best.nftTokenId };
}

export function filterDiscoverCloseCandidates(
  existingRows: DiscoverExistingRow[],
  ownedTokenIds: ReadonlySet<string>,
  inFlightIds: ReadonlySet<string>,
): string[] {
  const idsToClose: string[] = [];
  for (const row of existingRows) {
    if (row.status.trim().toLowerCase() === "closed") continue;
    if (inFlightIds.has(row.id)) continue;
    if (isRebalanceInFlightAutomation(row.automation)) continue;
    if (isDiscoverProtectedOrphan(row, ownedTokenIds)) continue;
    if (!ownedTokenIds.has(row.nftTokenId)) {
      idsToClose.push(row.id);
    }
  }
  return idsToClose;
}

/** Match a newly owned NFT to an orphan auto-rebalance row by pool (token0/token1/fee). */
export async function findOrphanRebalanceRowForMint(
  _db: Db,
  env: Env,
  params: {
    chainId: number;
    newNftTokenId: bigint;
    inFlightIds: ReadonlySet<string>;
    existingRows: DiscoverExistingRow[];
  },
): Promise<{ positionId: string; oldNftTokenId: string } | null> {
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

  return pickOrphanRebalanceRowForPool(
    newPoolKey,
    params.newNftTokenId.toString(),
    params.existingRows,
    params.inFlightIds,
  );
}

/** @deprecated Use findOrphanRebalanceRowForMint — kept for callers that only matched in-flight rows. */
export async function findInFlightRebalanceRowForMint(
  db: Db,
  env: Env,
  params: {
    userId: string;
    chainId: number;
    newNftTokenId: bigint;
    inFlightIds: ReadonlySet<string>;
    existingRows: DiscoverExistingRow[];
  },
): Promise<{ positionId: string; oldNftTokenId: string } | null> {
  if (params.inFlightIds.size === 0) return null;
  const match = await findOrphanRebalanceRowForMint(db, env, params);
  if (!match) return null;
  return params.inFlightIds.has(match.positionId) ? match : null;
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
