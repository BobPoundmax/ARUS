import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, sql, sum, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { getEffectiveSubscription } from "../billing/subscription.js";
import {
  accountLedgerEntries,
  positions,
  profiles,
  users,
  wallets,
} from "../db/schema.js";

export const ADMIN_USERS_DEFAULT_LIMIT = 10;

const optionalDecimal = z
  .string()
  .trim()
  .min(1)
  .refine((s) => /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s)), {
    message: "invalid_decimal",
  })
  .optional();

const optionalNonNegativeInt = z
  .string()
  .trim()
  .min(1)
  .refine((s) => /^\d+$/.test(s) && Number.isFinite(Number(s)), {
    message: "invalid_int",
  })
  .transform((s) => Number(s))
  .optional();

function isValidIsoDateString(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

const isoDateString = z
  .string()
  .refine((s) => isValidIsoDateString(s), { message: "invalid_date" })
  .optional();

export const adminUsersListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(ADMIN_USERS_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
  search: z
    .string()
    .trim()
    .min(1)
    .transform((s) => s.replace(/^@+/, "").toLowerCase())
    .optional(),
  createdFrom: isoDateString,
  createdTo: isoDateString,
  creditsMin: optionalDecimal,
  creditsMax: optionalDecimal,
  autoHistoryMin: optionalNonNegativeInt,
  autoHistoryMax: optionalNonNegativeInt,
  activeAutoMin: optionalNonNegativeInt,
  activeAutoMax: optionalNonNegativeInt,
});

export type AdminUsersListQuery = z.infer<typeof adminUsersListQuerySchema>;

export type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: Date | null;
  createdAt: Date;
  usdCreditBalance: string;
  autoRebalanceHistoryCount: number;
  activeAutoCount: number;
  subscriptionMaxSlots: number | null;
  wallet: {
    mode: string;
    executorAddress: string;
    encPayload: string | null;
  } | null;
};

export type AdminUsersListResponse = {
  users: Array<
    Omit<AdminUserRow, "createdAt" | "bannedAt"> & {
      createdAt: string;
      bannedAt: string | null;
    }
  >;
  total: number;
  limit: number;
  offset: number;
};

export function parseAdminUsersListQuery(raw: unknown):
  | { ok: true; data: AdminUsersListQuery }
  | { ok: false } {
  const parsed = adminUsersListQuerySchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  return { ok: true, data: parsed.data };
}

export function parseIsoDateStart(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

export function parseIsoDateEnd(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999Z`);
}

/** Count auto-rebalance segments (closeReason = rebalance) across positionChain JSON. */
export function countAutoRebalanceHistorySegments(automation: unknown): number {
  if (!automation || typeof automation !== "object") return 0;
  const chain = (automation as Record<string, unknown>).positionChain;
  if (!chain || typeof chain !== "object") return 0;
  const segments = (chain as Record<string, unknown>).segments;
  if (!Array.isArray(segments)) return 0;
  let n = 0;
  for (const seg of segments) {
    if (!seg || typeof seg !== "object") continue;
    if ((seg as Record<string, unknown>).closeReason === "rebalance") n += 1;
  }
  return n;
}

function creditsTotalSql(): SQL {
  return sql`(
    SELECT COALESCE(SUM(${accountLedgerEntries.amount}::numeric), 0)
    FROM ${accountLedgerEntries}
    WHERE ${accountLedgerEntries.userId} = ${users.id}
  )`;
}

function autoRebalanceHistoryCountSql(): SQL {
  return sql`COALESCE((
    SELECT SUM(sub.c)::int
    FROM (
      SELECT (
        SELECT COUNT(*)::int
        FROM jsonb_array_elements(
          COALESCE(${positions.automation}::jsonb->'positionChain'->'segments', '[]'::jsonb)
        ) AS seg
        WHERE seg->>'closeReason' = 'rebalance'
      ) AS c
      FROM ${positions}
      WHERE ${positions.userId} = ${users.id}
    ) AS sub
  ), 0)`;
}

function activeAutoCountSql(): SQL {
  return sql`COALESCE((
    SELECT COUNT(*)::int
    FROM ${positions}
    WHERE ${positions.userId} = ${users.id}
      AND ${positions.status} = 'active'
      AND coalesce(${positions.automation}::jsonb->'autoRebalance'->>'enabled', 'false') = 'true'
  ), 0)`;
}

function buildUserFilterConditions(filters: AdminUsersListQuery): SQL | undefined {
  const conditions: SQL[] = [];

  if (filters.search) {
    conditions.push(ilike(users.telegramUsername, `%${filters.search}%`));
  }
  if (filters.createdFrom) {
    conditions.push(gte(users.createdAt, parseIsoDateStart(filters.createdFrom)));
  }
  if (filters.createdTo) {
    conditions.push(lte(users.createdAt, parseIsoDateEnd(filters.createdTo)));
  }
  if (filters.creditsMin !== undefined) {
    conditions.push(sql`${creditsTotalSql()} >= ${filters.creditsMin}::numeric`);
  }
  if (filters.creditsMax !== undefined) {
    conditions.push(sql`${creditsTotalSql()} <= ${filters.creditsMax}::numeric`);
  }
  if (filters.autoHistoryMin !== undefined) {
    conditions.push(sql`${autoRebalanceHistoryCountSql()} >= ${filters.autoHistoryMin}`);
  }
  if (filters.autoHistoryMax !== undefined) {
    conditions.push(sql`${autoRebalanceHistoryCountSql()} <= ${filters.autoHistoryMax}`);
  }
  if (filters.activeAutoMin !== undefined) {
    conditions.push(sql`${activeAutoCountSql()} >= ${filters.activeAutoMin}`);
  }
  if (filters.activeAutoMax !== undefined) {
    conditions.push(sql`${activeAutoCountSql()} <= ${filters.activeAutoMax}`);
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function userMatchesSearch(username: string | null, search?: string): boolean {
  if (!search) return true;
  const normalized = (username ?? "").toLowerCase();
  return normalized.includes(search.toLowerCase());
}

export function userMatchesDateRange(createdAt: Date, createdFrom?: string, createdTo?: string): boolean {
  if (createdFrom && createdAt < parseIsoDateStart(createdFrom)) return false;
  if (createdTo && createdAt > parseIsoDateEnd(createdTo)) return false;
  return true;
}

export function userMatchesDecimalRange(
  value: string | number,
  min?: string,
  max?: string,
): boolean {
  const n = Number(value);
  if (!Number.isFinite(n)) return false;
  if (min !== undefined && n < Number(min)) return false;
  if (max !== undefined && n > Number(max)) return false;
  return true;
}

export function userMatchesIntRange(value: number, min?: number, max?: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

async function loadAdminUserAggregates(
  db: Db,
  userIds: string[],
): Promise<{
  balanceByUser: Map<string, string>;
  autoHistoryByUser: Map<string, number>;
  activeAutoByUser: Map<string, number>;
  maxSlotsByUser: Map<string, number | null>;
  latestPkByUser: Map<
    string,
    { walletId: string; mode: string; executorAddress: string; encPayload: string | null }
  >;
}> {
  const balanceByUser = new Map<string, string>();
  const autoHistoryByUser = new Map<string, number>();
  const activeAutoByUser = new Map<string, number>();
  const maxSlotsByUser = new Map<string, number | null>();
  const latestPkByUser = new Map<
    string,
    { walletId: string; mode: string; executorAddress: string; encPayload: string | null }
  >();

  if (userIds.length === 0) {
    return { balanceByUser, autoHistoryByUser, activeAutoByUser, maxSlotsByUser, latestPkByUser };
  }

  const balanceRows = await db
    .select({
      userId: accountLedgerEntries.userId,
      total: sum(accountLedgerEntries.amount),
    })
    .from(accountLedgerEntries)
    .where(inArray(accountLedgerEntries.userId, userIds))
    .groupBy(accountLedgerEntries.userId);

  for (const row of balanceRows) {
    const t = row.total;
    balanceByUser.set(row.userId, t === null || t === undefined ? "0" : String(t));
  }

  const historyRows = await db
    .select({
      userId: positions.userId,
      n: sql<number>`SUM((
        SELECT COUNT(*)::int
        FROM jsonb_array_elements(
          COALESCE(${positions.automation}::jsonb->'positionChain'->'segments', '[]'::jsonb)
        ) AS seg
        WHERE seg->>'closeReason' = 'rebalance'
      ))`.mapWith(Number),
    })
    .from(positions)
    .where(inArray(positions.userId, userIds))
    .groupBy(positions.userId);

  for (const row of historyRows) {
    autoHistoryByUser.set(row.userId, Number(row.n) || 0);
  }

  const activeRows = await db
    .select({
      userId: positions.userId,
      n: count(),
    })
    .from(positions)
    .where(
      and(
        inArray(positions.userId, userIds),
        eq(positions.status, "active"),
        sql`coalesce(${positions.automation}::jsonb->'autoRebalance'->>'enabled', 'false') = 'true'`,
      ),
    )
    .groupBy(positions.userId);

  for (const row of activeRows) {
    activeAutoByUser.set(row.userId, Number(row.n));
  }

  const profileRows = await db
    .select({
      userId: profiles.userId,
      subscriptionTier: profiles.subscriptionTier,
      subscriptionExpiresAt: profiles.subscriptionExpiresAt,
      subscriptionAutoRenew: profiles.subscriptionAutoRenew,
      subscriptionLastPaidUsd: profiles.subscriptionLastPaidUsd,
      subscriptionRenewalTier: profiles.subscriptionRenewalTier,
    })
    .from(profiles)
    .where(inArray(profiles.userId, userIds));

  for (const row of profileRows) {
    const sub = getEffectiveSubscription(row);
    maxSlotsByUser.set(row.userId, sub.maxSlots);
  }

  const walletRows = await db
    .select({
      id: wallets.id,
      userId: wallets.userId,
      mode: wallets.mode,
      executorAddress: wallets.executorAddress,
      encPayload: wallets.encPayload,
      createdAt: wallets.createdAt,
    })
    .from(wallets)
    .where(and(inArray(wallets.userId, userIds), isNull(wallets.revokedAt), eq(wallets.mode, "pk")))
    .orderBy(desc(wallets.createdAt));

  for (const w of walletRows) {
    if (!latestPkByUser.has(w.userId)) {
      latestPkByUser.set(w.userId, {
        walletId: w.id,
        mode: w.mode,
        executorAddress: w.executorAddress,
        encPayload: w.encPayload,
      });
    }
  }

  return { balanceByUser, autoHistoryByUser, activeAutoByUser, maxSlotsByUser, latestPkByUser };
}

function toAdminUserRow(
  u: {
    id: string;
    telegramId: number;
    telegramUsername: string | null;
    bannedAt: Date | null;
    createdAt: Date;
  },
  aggregates: Awaited<ReturnType<typeof loadAdminUserAggregates>>,
): AdminUserRow {
  const pk = aggregates.latestPkByUser.get(u.id);
  return {
    userId: u.id,
    telegramId: u.telegramId,
    telegramUsername: u.telegramUsername,
    bannedAt: u.bannedAt,
    createdAt: u.createdAt,
    usdCreditBalance: aggregates.balanceByUser.get(u.id) ?? "0",
    autoRebalanceHistoryCount: aggregates.autoHistoryByUser.get(u.id) ?? 0,
    activeAutoCount: aggregates.activeAutoByUser.get(u.id) ?? 0,
    subscriptionMaxSlots: aggregates.maxSlotsByUser.get(u.id) ?? null,
    wallet: pk
      ? {
          mode: pk.mode,
          executorAddress: pk.executorAddress,
          encPayload: pk.encPayload,
        }
      : null,
  };
}

function serializeAdminUserRow(row: AdminUserRow): AdminUsersListResponse["users"][number] {
  return {
    userId: row.userId,
    telegramId: row.telegramId,
    telegramUsername: row.telegramUsername,
    bannedAt: row.bannedAt ? row.bannedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    usdCreditBalance: row.usdCreditBalance,
    autoRebalanceHistoryCount: row.autoRebalanceHistoryCount,
    activeAutoCount: row.activeAutoCount,
    subscriptionMaxSlots: row.subscriptionMaxSlots,
    wallet: row.wallet,
  };
}

export async function listAdminUsers(
  db: Db,
  filters: AdminUsersListQuery,
): Promise<AdminUsersListResponse> {
  const whereClause = buildUserFilterConditions(filters);

  const countQuery = db.select({ total: count() }).from(users);
  const [{ total: totalRaw }] = whereClause
    ? await countQuery.where(whereClause)
    : await countQuery;
  const total = Number(totalRaw);

  const pageQuery = db
    .select({
      id: users.id,
      telegramId: users.telegramId,
      telegramUsername: users.telegramUsername,
      bannedAt: users.bannedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt))
    .limit(filters.limit)
    .offset(filters.offset);

  const pageUsers = whereClause ? await pageQuery.where(whereClause) : await pageQuery;

  if (pageUsers.length === 0) {
    return { users: [], total, limit: filters.limit, offset: filters.offset };
  }

  const aggregates = await loadAdminUserAggregates(
    db,
    pageUsers.map((u) => u.id),
  );

  return {
    users: pageUsers.map((u) => serializeAdminUserRow(toAdminUserRow(u, aggregates))),
    total,
    limit: filters.limit,
    offset: filters.offset,
  };
}

export async function getAdminUserById(db: Db, userId: string): Promise<AdminUserRow | null> {
  const [target] = await db
    .select({
      id: users.id,
      telegramId: users.telegramId,
      telegramUsername: users.telegramUsername,
      bannedAt: users.bannedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!target) return null;

  const aggregates = await loadAdminUserAggregates(db, [userId]);
  return toAdminUserRow(target, aggregates);
}

export function serializeAdminUser(row: AdminUserRow): AdminUsersListResponse["users"][number] {
  return serializeAdminUserRow(row);
}
