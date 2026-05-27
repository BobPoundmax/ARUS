import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, sql, sum, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import {
  accountLedgerEntries,
  positions,
  profiles,
  users,
  walletNativeBalances,
  wallets,
} from "../db/schema.js";

export const ADMIN_USERS_DEFAULT_LIMIT = 10;
export const ADMIN_USERS_DEFAULT_CHAIN_ID = 8453;

const optionalDecimal = z
  .string()
  .trim()
  .min(1)
  .refine((s) => /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s)), {
    message: "invalid_decimal",
  })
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
  nativeMin: optionalDecimal,
  nativeMax: optionalDecimal,
});

export type AdminUsersListQuery = z.infer<typeof adminUsersListQuerySchema>;

export type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: Date | null;
  createdAt: Date;
  usdCreditBalance: string;
  automatedPositionCount: number;
  walletNativeWei: string | null;
  walletNativeChainId: number | null;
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

function creditsTotalSql(): SQL {
  return sql`(
    SELECT COALESCE(SUM(${accountLedgerEntries.amount}::numeric), 0)
    FROM ${accountLedgerEntries}
    WHERE ${accountLedgerEntries.userId} = ${users.id}
  )`;
}

function nativeEthSql(): SQL {
  return sql`COALESCE((
    SELECT COALESCE(${walletNativeBalances.nativeWei}::numeric, 0) / 1e18
    FROM ${wallets} w
    LEFT JOIN ${profiles} p ON p.user_id = w.user_id
    LEFT JOIN ${walletNativeBalances} wnb
      ON wnb.wallet_id = w.id
      AND wnb.chain_id = COALESCE(p.ui_default_chain_id, ${ADMIN_USERS_DEFAULT_CHAIN_ID})
    WHERE w.user_id = ${users.id}
      AND w.mode = 'pk'
      AND w.revoked_at IS NULL
    ORDER BY w.created_at DESC
    LIMIT 1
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
  if (filters.nativeMin !== undefined) {
    conditions.push(sql`${nativeEthSql()} >= ${filters.nativeMin}::numeric`);
  }
  if (filters.nativeMax !== undefined) {
    conditions.push(sql`${nativeEthSql()} <= ${filters.nativeMax}::numeric`);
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

export function weiToEth(wei: string | null | undefined): number {
  if (!wei) return 0;
  try {
    return Number(BigInt(wei)) / 1e18;
  } catch {
    return 0;
  }
}

async function loadAdminUserAggregates(
  db: Db,
  userIds: string[],
): Promise<{
  balanceByUser: Map<string, string>;
  autoCountByUser: Map<string, number>;
  latestPkByUser: Map<
    string,
    { walletId: string; mode: string; executorAddress: string; encPayload: string | null }
  >;
  defaultChainByUser: Map<string, number>;
  nativeByUser: Map<string, { wei: string; chainId: number }>;
}> {
  const balanceByUser = new Map<string, string>();
  const autoCountByUser = new Map<string, number>();
  const latestPkByUser = new Map<
    string,
    { walletId: string; mode: string; executorAddress: string; encPayload: string | null }
  >();
  const defaultChainByUser = new Map<string, number>();
  const nativeByUser = new Map<string, { wei: string; chainId: number }>();

  if (userIds.length === 0) {
    return { balanceByUser, autoCountByUser, latestPkByUser, defaultChainByUser, nativeByUser };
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

  const autoRows = await db
    .select({
      userId: positions.userId,
      n: count(),
    })
    .from(positions)
    .where(
      and(
        inArray(positions.userId, userIds),
        sql`coalesce(${positions.automation}::jsonb->'autoRebalance'->>'enabled', 'false') = 'true'`,
      ),
    )
    .groupBy(positions.userId);

  for (const row of autoRows) {
    autoCountByUser.set(row.userId, Number(row.n));
  }

  const profileRows = await db
    .select({
      userId: profiles.userId,
      uiDefaultChainId: profiles.uiDefaultChainId,
    })
    .from(profiles)
    .where(inArray(profiles.userId, userIds));

  for (const row of profileRows) {
    defaultChainByUser.set(row.userId, row.uiDefaultChainId);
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

  const walletIds = [...latestPkByUser.values()].map((w) => w.walletId);
  if (walletIds.length > 0) {
    const nativeRows = await db
      .select({
        userId: walletNativeBalances.userId,
        walletId: walletNativeBalances.walletId,
        chainId: walletNativeBalances.chainId,
        nativeWei: walletNativeBalances.nativeWei,
      })
      .from(walletNativeBalances)
      .where(inArray(walletNativeBalances.walletId, walletIds));

    for (const userId of userIds) {
      const pk = latestPkByUser.get(userId);
      if (!pk) continue;
      const chainId = defaultChainByUser.get(userId) ?? ADMIN_USERS_DEFAULT_CHAIN_ID;
      const hit = nativeRows.find((r) => r.walletId === pk.walletId && r.chainId === chainId);
      if (hit) {
        nativeByUser.set(userId, { wei: hit.nativeWei, chainId: hit.chainId });
      }
    }
  }

  return { balanceByUser, autoCountByUser, latestPkByUser, defaultChainByUser, nativeByUser };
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
  const native = aggregates.nativeByUser.get(u.id);
  return {
    userId: u.id,
    telegramId: u.telegramId,
    telegramUsername: u.telegramUsername,
    bannedAt: u.bannedAt,
    createdAt: u.createdAt,
    usdCreditBalance: aggregates.balanceByUser.get(u.id) ?? "0",
    automatedPositionCount: aggregates.autoCountByUser.get(u.id) ?? 0,
    walletNativeWei: native?.wei ?? null,
    walletNativeChainId: native?.chainId ?? null,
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
    automatedPositionCount: row.automatedPositionCount,
    walletNativeWei: row.walletNativeWei,
    walletNativeChainId: row.walletNativeChainId,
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
