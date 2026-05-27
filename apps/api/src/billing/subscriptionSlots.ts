import {
  comparePositionVolume,
  isSlotLimitExceeded,
  maxSlotsForTier,
  positionUsdFromSync,
  type SubscriptionTier,
} from "@arus/domain";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { positions, wallets } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { revokePositionDelegation } from "../services/delegation/delegationService.js";
import { getTokenMetaForSync } from "../services/positionPerformanceService.js";
import { getUserSubscriptionState } from "./subscription.js";

export class AutoRebalanceSlotLimitError extends Error {
  readonly code = "auto_rebalance_slot_limit" as const;
  readonly limit: number;
  readonly current: number;

  constructor(limit: number, current: number) {
    super("auto_rebalance_slot_limit");
    this.limit = limit;
    this.current = current;
  }
}

function isAutoRebalanceEnabled(automation: unknown): boolean {
  if (!automation || typeof automation !== "object") return false;
  const ar = (automation as Record<string, unknown>).autoRebalance;
  if (!ar || typeof ar !== "object") return false;
  return (ar as { enabled?: boolean }).enabled === true;
}

function disableAutoRebalanceInAutomation(automation: Record<string, unknown>): Record<string, unknown> {
  const ar = automation.autoRebalance;
  if (!ar || typeof ar !== "object") return automation;
  return {
    ...automation,
    autoRebalance: {
      ...(ar as Record<string, unknown>),
      enabled: false,
    },
  };
}

export async function countEnabledAutoRebalancePositions(
  db: Db,
  userId: string,
  excludePositionId?: string,
): Promise<number> {
  const rows = await db
    .select({ id: positions.id, automation: positions.automation })
    .from(positions)
    .where(and(eq(positions.userId, userId), eq(positions.status, "active")));

  let count = 0;
  for (const row of rows) {
    if (excludePositionId && row.id === excludePositionId) continue;
    if (isAutoRebalanceEnabled(row.automation)) count += 1;
  }
  return count;
}

export async function assertAutoRebalanceSlotAvailable(
  db: Db,
  userId: string,
  positionId: string,
): Promise<void> {
  const sub = await getUserSubscriptionState(db, userId);
  const max = maxSlotsForTier(sub.tier);
  if (max === null) return;

  const enabledCount = await countEnabledAutoRebalancePositions(db, userId, positionId);
  if (isSlotLimitExceeded(enabledCount, sub.tier)) {
    throw new AutoRebalanceSlotLimitError(max, enabledCount);
  }
}

type PositionRow = {
  id: string;
  chainId: number;
  nftTokenId: string;
  automation: Record<string, unknown> | null;
};

function sortPositionsByVolume(rows: PositionRow[]): PositionRow[] {
  const scored = rows.map((row) => {
    const automation =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : null;
    const sync =
      automation?.syncSnapshot && typeof automation.syncSnapshot === "object"
        ? (automation.syncSnapshot as Record<string, unknown>)
        : null;
    let usd = null;
    if (sync) {
      const meta = getTokenMetaForSync(row.chainId, sync);
      if (meta) usd = positionUsdFromSync(sync, meta);
    }
    return { row, usd };
  });

  scored.sort((a, b) =>
    comparePositionVolume(a.usd, b.usd, a.row.nftTokenId, b.row.nftTokenId),
  );
  return scored.map((s) => s.row);
}

export async function enforceAutoRebalanceSlotLimits(
  db: Db,
  env: Env,
  userId: string,
  tierOverride?: SubscriptionTier,
): Promise<{ disabled: string[] }> {
  const sub = tierOverride
    ? { tier: tierOverride, maxSlots: maxSlotsForTier(tierOverride) }
    : await getUserSubscriptionState(db, userId);
  const max = maxSlotsForTier(sub.tier);
  if (max === null) return { disabled: [] };

  const rows = await db
    .select({
      id: positions.id,
      chainId: positions.chainId,
      nftTokenId: positions.nftTokenId,
      automation: positions.automation,
    })
    .from(positions)
    .where(and(eq(positions.userId, userId), eq(positions.status, "active")));

  const enabled = rows.filter((r) =>
    isAutoRebalanceEnabled(r.automation),
  ) as PositionRow[];

  if (enabled.length <= max) return { disabled: [] };

  const sorted = sortPositionsByVolume(enabled);
  const toDisable = sorted.slice(max);
  const disabled: string[] = [];

  const [wallet] = await db
    .select({ mode: wallets.mode })
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)))
    .limit(1);

  for (const row of toDisable) {
    const automation =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : {};
    const nextAutomation = disableAutoRebalanceInAutomation(automation);
    await db
      .update(positions)
      .set({ automation: nextAutomation })
      .where(and(eq(positions.id, row.id), eq(positions.userId, userId)));

    if (wallet?.mode === "wc") {
      await revokePositionDelegation(db, env, { userId, positionId: row.id });
    }
    disabled.push(row.id);
  }

  return { disabled };
}

/** Count enabled positions including the one being enabled (for guard before persist). */
export async function willExceedSlotLimit(
  db: Db,
  userId: string,
  positionId: string,
): Promise<{ exceeded: boolean; limit: number; current: number }> {
  const sub = await getUserSubscriptionState(db, userId);
  const max = maxSlotsForTier(sub.tier);
  if (max === null) return { exceeded: false, limit: Infinity, current: 0 };

  const enabledCount = await countEnabledAutoRebalancePositions(db, userId, positionId);
  return {
    exceeded: isSlotLimitExceeded(enabledCount, sub.tier),
    limit: max,
    current: enabledCount,
  };
}
