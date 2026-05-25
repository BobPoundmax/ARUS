import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, count, desc, eq, inArray, isNull, sql, sum } from "drizzle-orm";
import { z } from "zod";
import { getUsdCreditBalance } from "../billing/balance.js";
import type { Db } from "../db/client.js";
import { syncUserFromTelegramAuth } from "../db/syncUserFromTelegram.js";
import { accountLedgerEntries, positions, profiles, users, wallets } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { getAdminTelegramBotToken } from "../lib/env.js";
import { signSession } from "../lib/jwt.js";
import { parseInitDataUser, validateTelegramInitData } from "../lib/telegram.js";
import {
  buildAdminGroupsFromFlatSegments,
  flattenChainHistoryForAdmin,
  purgeChainSegmentPermanently,
  type ChainHistorySegmentSource,
} from "../services/rebalance/chainHistoryService.js";
import { isAdminOperator } from "./isAdminOperator.js";

const LEDGER_HISTORY_LIMIT = 200;

type AdminUserBase = {
  id: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: Date | null;
};

type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: Date | null;
  usdCreditBalance: string;
  automatedPositionCount: number;
  wallet: {
    mode: string;
    executorAddress: string;
    encPayload: string | null;
  } | null;
};

async function loadAdminUserAggregates(
  db: Db,
  userIds: string[],
): Promise<{
  balanceByUser: Map<string, string>;
  autoCountByUser: Map<string, number>;
  latestPkByUser: Map<string, { mode: string; executorAddress: string; encPayload: string | null }>;
}> {
  const balanceByUser = new Map<string, string>();
  const autoCountByUser = new Map<string, number>();
  const latestPkByUser = new Map<
    string,
    { mode: string; executorAddress: string; encPayload: string | null }
  >();

  if (userIds.length === 0) {
    return { balanceByUser, autoCountByUser, latestPkByUser };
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

  const walletRows = await db
    .select({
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
        mode: w.mode,
        executorAddress: w.executorAddress,
        encPayload: w.encPayload,
      });
    }
  }

  return { balanceByUser, autoCountByUser, latestPkByUser };
}

function toAdminUserRow(
  u: AdminUserBase,
  aggregates: Awaited<ReturnType<typeof loadAdminUserAggregates>>,
): AdminUserRow {
  const pk = aggregates.latestPkByUser.get(u.id);
  return {
    userId: u.id,
    telegramId: u.telegramId,
    telegramUsername: u.telegramUsername,
    bannedAt: u.bannedAt,
    usdCreditBalance: aggregates.balanceByUser.get(u.id) ?? "0",
    automatedPositionCount: aggregates.autoCountByUser.get(u.id) ?? 0,
    wallet: pk
      ? {
          mode: pk.mode,
          executorAddress: pk.executorAddress,
          encPayload: pk.encPayload,
        }
      : null,
  };
}

function isSignedDecimalString(s: string): boolean {
  const t = s.trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return false;
  return Number.isFinite(Number(t));
}

export function registerAdminRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    env: Env;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    cookieOpts: {
      path: string;
      httpOnly: boolean;
      sameSite: "none" | "lax";
      secure: boolean;
      maxAge: number;
    };
  },
): void {
  const { db, env, requireUser, requireAdmin, cookieOpts } = opts;
  const adminChain = { preHandler: [requireUser, requireAdmin] };

  app.post("/admin/auth/telegram", async (req, reply) => {
    const body = z.object({ initData: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: "invalid_body" });
    const token = getAdminTelegramBotToken(env);
    if (!validateTelegramInitData(body.data.initData, token)) {
      return reply.status(401).send({ error: "invalid_init_data" });
    }
    const tg = parseInitDataUser(body.data.initData);
    if (!tg?.id) return reply.status(400).send({ error: "no_user" });
    if (!isAdminOperator(env, tg)) {
      return reply.status(403).send({ error: "admin_forbidden" });
    }

    let sync: Awaited<ReturnType<typeof syncUserFromTelegramAuth>>;
    try {
      sync = await syncUserFromTelegramAuth(db, tg, { skipBanCheck: true });
    } catch {
      return reply.status(500).send({ error: "create_user" });
    }
    if (!sync.ok) {
      return reply.status(403).send({ error: "access_restricted" });
    }
    const { userId } = sync;
    await db.insert(profiles).values({ userId }).onConflictDoNothing();

    const accessToken = await signSession(env, userId, { admin: true });
    reply.setCookie("session", accessToken, cookieOpts);
    return { ok: true, userId, accessToken };
  });

  app.get("/admin/users", adminChain, async () => {
    const allUsers = await db.select({
      id: users.id,
      telegramId: users.telegramId,
      telegramUsername: users.telegramUsername,
      bannedAt: users.bannedAt,
    }).from(users);
    const userIds = allUsers.map((u) => u.id);
    if (userIds.length === 0) return { users: [] };

    const aggregates = await loadAdminUserAggregates(db, userIds);
    return {
      users: allUsers.map((u) => toAdminUserRow(u, aggregates)),
    };
  });

  app.get<{ Params: { id: string } }>("/admin/users/:id", adminChain, async (req, reply) => {
    const targetId = req.params.id;
    const [target] = await db
      .select({
        id: users.id,
        telegramId: users.telegramId,
        telegramUsername: users.telegramUsername,
        bannedAt: users.bannedAt,
      })
      .from(users)
      .where(eq(users.id, targetId))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "not_found" });

    const aggregates = await loadAdminUserAggregates(db, [targetId]);
    return toAdminUserRow(target, aggregates);
  });

  app.get<{ Params: { id: string } }>(
    "/admin/users/:id/chain-history",
    adminChain,
    async (req, reply) => {
      const targetId = req.params.id;
      const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
      if (!target) return reply.status(404).send({ error: "not_found" });

      const list = await db
        .select()
        .from(positions)
        .where(eq(positions.userId, targetId))
        .orderBy(desc(positions.createdAt));

      const segments = flattenChainHistoryForAdmin(list);
      return {
        segments,
        positions: buildAdminGroupsFromFlatSegments(segments, list),
      };
    },
  );

  app.delete<{ Params: { positionId: string; segmentIndex: string } }>(
    "/admin/positions/:positionId/chain-history/segments/:segmentIndex",
    adminChain,
    async (req, reply) => {
      const positionId = req.params.positionId;
      const segmentIndex = Number(req.params.segmentIndex);
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0) {
        return reply.status(400).send({ error: "invalid_segment_index" });
      }

      const query = z
        .object({ source: z.enum(["chain", "archived"]).optional() })
        .safeParse(req.query);
      const source: ChainHistorySegmentSource = query.success
        ? (query.data.source ?? "chain")
        : "chain";

      const [p] = await db.select().from(positions).where(eq(positions.id, positionId)).limit(1);
      if (!p) return reply.status(404).send({ error: "not_found" });

      const automation =
        p.automation && typeof p.automation === "object"
          ? (p.automation as Record<string, unknown>)
          : {};

      const { automation: next, purged } = purgeChainSegmentPermanently(
        automation,
        segmentIndex,
        source,
      );
      if (!purged) {
        return reply.status(400).send({ error: "segment_not_found" });
      }

      await db.update(positions).set({ automation: next }).where(eq(positions.id, p.id));
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>("/admin/users/:id/ledger", adminChain, async (req, reply) => {
    const targetId = req.params.id;
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
    if (!target) return reply.status(404).send({ error: "not_found" });

    const rows = await db
      .select({
        id: accountLedgerEntries.id,
        amount: accountLedgerEntries.amount,
        type: accountLedgerEntries.type,
        reference: accountLedgerEntries.reference,
        createdAt: accountLedgerEntries.createdAt,
      })
      .from(accountLedgerEntries)
      .where(eq(accountLedgerEntries.userId, targetId))
      .orderBy(desc(accountLedgerEntries.createdAt))
      .limit(LEDGER_HISTORY_LIMIT);

    return {
      entries: rows.map((row) => ({
        id: row.id,
        amount: String(row.amount),
        type: row.type,
        reference: row.reference ?? {},
        createdAt: row.createdAt.toISOString(),
      })),
    };
  });

  const patchBalance = z.object({
    delta: z.string().min(1),
    idempotencyKey: z.string().min(8).max(200),
  });

  app.patch<{ Params: { id: string } }>("/admin/users/:id/balance", adminChain, async (req, reply) => {
    const targetId = req.params.id;
    const parsed = patchBalance.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    if (!isSignedDecimalString(parsed.data.delta)) {
      return reply.status(400).send({ error: "invalid_delta" });
    }

    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
    if (!target) return reply.status(404).send({ error: "not_found" });

    const key = `admin_balance:${parsed.data.idempotencyKey}`;
    try {
      await db.insert(accountLedgerEntries).values({
        userId: targetId,
        amount: parsed.data.delta.trim(),
        currency: "USD_CREDIT",
        type: "admin_adjust",
        reference: { adminUserId: req.userId ?? null },
        idempotencyKey: key,
      });
    } catch (e: unknown) {
      const code = typeof e === "object" && e && "code" in e ? (e as { code?: string }).code : "";
      if (code === "23505") {
        return reply.status(409).send({ error: "idempotency_conflict" });
      }
      throw e;
    }

    const usdCreditBalance = await getUsdCreditBalance(db, targetId);
    return { ok: true, userId: targetId, usdCreditBalance };
  });

  const patchBan = z.object({
    banned: z.boolean(),
  });

  app.patch<{ Params: { id: string } }>("/admin/users/:id/ban", adminChain, async (req, reply) => {
    const targetId = req.params.id;
    const parsed = patchBan.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });

    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
    if (!target) return reply.status(404).send({ error: "not_found" });

    await db
      .update(users)
      .set({ bannedAt: parsed.data.banned ? new Date() : null })
      .where(eq(users.id, targetId));

    return { ok: true, userId: targetId, banned: parsed.data.banned };
  });
}
