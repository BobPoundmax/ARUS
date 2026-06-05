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
  isRecoveryAbandoned,
  positionHasAutoRebalanceEnabled,
} from "../rebalance/rebalanceRecovery.js";
import { parseChain } from "../positionPerformanceService.js";
import { liquidityBigIntFromSyncSnapshot } from "./rebalanceCalls.js";

export type DiscoverExistingRow = {
  id: string;
  nftTokenId: string;
  status: string;
  automation: unknown;
  createdAt?: Date | string | null;
};

/**
 * NFT token IDs that already belong to a tracked position chain (current chain
 * segments or archived segments). A leftover NFT from a prior rebalance/recovery
 * must not be re-imported by discover as a brand-new (un-automated) position.
 */
export function collectKnownChainNftTokenIds(rows: DiscoverExistingRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row.nftTokenId === "string" && row.nftTokenId.length > 0) {
      ids.add(row.nftTokenId);
    }
    const automation =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : null;
    if (!automation) continue;
    const chain = parseChain(automation.positionChain);
    if (chain) {
      for (const seg of chain.segments) {
        if (typeof seg.nftTokenId === "string" && seg.nftTokenId.length > 0) {
          ids.add(seg.nftTokenId);
        }
      }
    }
    const archived = automation.archivedChainSegments;
    if (Array.isArray(archived)) {
      for (const seg of archived) {
        if (seg && typeof seg === "object") {
          const tid = (seg as Record<string, unknown>).nftTokenId;
          if (typeof tid === "string" && tid.length > 0) ids.add(tid);
          else if (typeof tid === "number" && Number.isFinite(tid)) ids.add(String(tid));
        }
      }
    }
  }
  return ids;
}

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

function orphanRecoveryScore(row: DiscoverExistingRow, inFlightIds: ReadonlySet<string>): number {
  let score = 0;
  if (inFlightIds.has(row.id)) score += 100;
  const automation =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : null;
  if (automation?.recoveryPending === true) score += 200;
  if (isRebalanceInFlightAutomation(row.automation)) score += 50;
  const chain = automation ? parseChain(automation.positionChain) : null;
  const active = chain?.segments.find((s) => s.endedAt === null);
  if (active?.closeSyncSnapshot) score += 150;
  const sync = syncSnapshotFromAutomation(row.automation);
  if (sync && liquidityBigIntFromSyncSnapshot(sync) === 0n) score += 75;
  if (row.status.trim().toLowerCase() === "closed") score += 10;
  return score;
}

function chainSegmentCount(row: DiscoverExistingRow): number {
  const automation =
    row.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : null;
  return parseChain(automation?.positionChain)?.segments.length ?? 0;
}

/** Prefer in-flight / recovering rows, then position-chain parents, then oldest createdAt. */
export function pickOrphanRebalanceRowForPool(
  newPoolKey: string,
  newNftTokenId: string,
  existingRows: DiscoverExistingRow[],
  inFlightIds: ReadonlySet<string>,
): { positionId: string; oldNftTokenId: string } | null {
  type Scored = { row: DiscoverExistingRow; score: number; createdAtMs: number; segmentCount: number };
  const scored: Scored[] = [];

  for (const row of existingRows) {
    if (row.nftTokenId === newNftTokenId) continue;
    if (isPositionLifecycleTerminated(row.status, row.automation)) continue;
    if (!positionHasAutoRebalanceEnabled(row.automation)) continue;
    const sync = syncSnapshotFromAutomation(row.automation);
    const rowPoolKey = poolKeyFromSync(sync);
    if (rowPoolKey !== newPoolKey) continue;

    scored.push({
      row,
      score: orphanRecoveryScore(row, inFlightIds),
      createdAtMs: rowCreatedAtMs(row),
      segmentCount: chainSegmentCount(row),
    });
  }

  if (scored.length === 0) {
    return pickAbandonedOrphanRebalanceRowForPool(newPoolKey, newNftTokenId, existingRows);
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.segmentCount !== a.segmentCount) return b.segmentCount - a.segmentCount;
    return a.createdAtMs - b.createdAtMs;
  });
  const best = scored[0]!.row;
  return { positionId: best.id, oldNftTokenId: best.nftTokenId };
}

/** Last resort: link a new owned NFT to an abandoned auto-rebalance row in the same pool. */
function pickAbandonedOrphanRebalanceRowForPool(
  newPoolKey: string,
  newNftTokenId: string,
  existingRows: DiscoverExistingRow[],
): { positionId: string; oldNftTokenId: string } | null {
  type Scored = { row: DiscoverExistingRow; segmentCount: number; createdAtMs: number };
  const scored: Scored[] = [];
  for (const row of existingRows) {
    if (row.nftTokenId === newNftTokenId) continue;
    const st = row.status.trim().toLowerCase();
    if (st === "archived") continue;
    if (!isRecoveryAbandoned(row.automation)) continue;
    if (!positionHasAutoRebalanceEnabled(row.automation)) continue;
    const sync = syncSnapshotFromAutomation(row.automation);
    if (poolKeyFromSync(sync) !== newPoolKey) continue;
    scored.push({
      row,
      segmentCount: chainSegmentCount(row),
      createdAtMs: rowCreatedAtMs(row),
    });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => {
    if (b.segmentCount !== a.segmentCount) return b.segmentCount - a.segmentCount;
    return a.createdAtMs - b.createdAtMs;
  });
  const best = scored[0]!.row;
  return { positionId: best.id, oldNftTokenId: best.nftTokenId };
}

/**
 * Row tracks an empty NFT but the executor still owns a funded NFT in the same pool
 * (common after failed tail-mint retries). Prefer highest liquidity candidate.
 */
export async function findFundedOrphanNftForMislinkedRow(
  env: Env,
  params: {
    chainId: number;
    row: DiscoverExistingRow;
    ownedTokenIds: readonly bigint[];
    existingRows: DiscoverExistingRow[];
    inFlightIds: ReadonlySet<string>;
  },
): Promise<string | null> {
  if (isPositionLifecycleTerminated(params.row.status, params.row.automation)) return null;
  if (params.inFlightIds.has(params.row.id)) return null;
  if (!positionHasAutoRebalanceEnabled(params.row.automation)) return null;

  const sync = syncSnapshotFromAutomation(params.row.automation);
  const rowPoolKey = poolKeyFromSync(sync);
  if (!rowPoolKey) return null;
  if (liquidityBigIntFromSyncSnapshot(sync) > 0n) return null;

  const client = getPublicClient(params.chainId, env);
  let best: { tokenId: string; liquidity: bigint } | null = null;

  for (const tid of params.ownedTokenIds) {
    const tidStr = tid.toString();
    if (tidStr === params.row.nftTokenId) continue;
    const takenByOther = params.existingRows.some(
      (r) => r.id !== params.row.id && r.nftTokenId === tidStr,
    );
    if (takenByOther) continue;

    let snap;
    try {
      snap = await readPositionSnapshot(client, params.chainId, tid);
    } catch {
      continue;
    }
    const poolKey = poolKeyFromSync({
      token0: snap.token0,
      token1: snap.token1,
      fee: snap.fee,
    });
    if (poolKey !== rowPoolKey) continue;
    const liq = BigInt(snap.liquidity);
    if (liq === 0n) continue;
    if (!best || liq > best.liquidity) {
      best = { tokenId: tidStr, liquidity: liq };
    }
  }

  return best?.tokenId ?? null;
}

export function filterDiscoverCloseCandidates(
  existingRows: DiscoverExistingRow[],
  ownedTokenIds: ReadonlySet<string>,
  inFlightIds: ReadonlySet<string>,
): string[] {
  const idsToClose: string[] = [];
  for (const row of existingRows) {
    const statusLower = row.status.trim().toLowerCase();
    if (statusLower === "closed" || statusLower === "archived" || statusLower === "inactive") {
      continue;
    }
    if (isPositionLifecycleTerminated(row.status, row.automation)) continue;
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
  const [row] = await db
    .select({ automation: positions.automation })
    .from(positions)
    .where(eq(positions.id, positionId))
    .limit(1);
  const prev =
    row?.automation && typeof row.automation === "object"
      ? (row.automation as Record<string, unknown>)
      : {};
  const automation: Record<string, unknown> = { ...prev };
  delete automation.recoveryAbandonedAt;
  delete automation.recoveryLastFailureReason;
  delete automation.recoveryArchivedAt;

  await db
    .update(positions)
    .set({ nftTokenId: newNftTokenId, status: "active", automation })
    .where(eq(positions.id, positionId));
}
