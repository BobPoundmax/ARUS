import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, count, desc, eq, inArray, isNull, sql, sum } from "drizzle-orm";
import { z } from "zod";
import { getUsdCreditBalance } from "../billing/balance.js";
import { grantSignupPromo } from "../billing/promo.js";
import type { Db } from "../db/client.js";
import { accountLedgerEntries, positions, profiles, users, wallets } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { getAdminTelegramBotToken } from "../lib/env.js";
import { signSession } from "../lib/jwt.js";
import { parseInitDataUser, validateTelegramInitData } from "../lib/telegram.js";
import { agentDebugLog } from "../debug/agentDebugLog.js";
import { isAdminOperator } from "./isAdminOperator.js";

function fingerprintEncPayload(encPayload: string | null): {
  sha256Prefix: string | null;
  byteLength: number;
} {
  if (!encPayload || encPayload.length === 0) {
    return { sha256Prefix: null, byteLength: 0 };
  }
  const hash = crypto.createHash("sha256").update(encPayload, "utf8").digest("hex");
  return { sha256Prefix: hash.slice(0, 16), byteLength: Buffer.byteLength(encPayload, "utf8") };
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
    const nameAllowCount = env.ADMIN_ALLOWED_TELEGRAM_USERNAMES.split(",").filter((s) => s.trim()).length;
    const idAllowCount = env.ADMIN_ALLOWED_TELEGRAM_IDS.split(",").filter((s) => s.trim()).length;
    const initOk = validateTelegramInitData(body.data.initData, token);
    // #region agent log
    agentDebugLog({
      hypothesisId: "H5",
      location: "registerAdminRoutes.ts:adminAuth",
      message: "initData_signature_check",
      data: {
        initDataValid: initOk,
        usesDedicatedAdminToken: Boolean(env.ADMIN_TELEGRAM_BOT_TOKEN),
        allowlistNameEntries: nameAllowCount,
        allowlistIdEntries: idAllowCount,
      },
    });
    // #endregion
    if (!initOk) {
      return reply.status(401).send({ error: "invalid_init_data" });
    }
    const tg = parseInitDataUser(body.data.initData);
    if (!tg?.id) return reply.status(400).send({ error: "no_user" });
    const allowed = isAdminOperator(env, tg);
    // #region agent log
    agentDebugLog({
      hypothesisId: "H4",
      location: "registerAdminRoutes.ts:adminAuth",
      message: "allowlist_check",
      data: {
        operatorAllowed: allowed,
        tgHasUsername: typeof tg.username === "string" && tg.username.length > 0,
      },
    });
    // #endregion
    if (!allowed) {
      return reply.status(403).send({ error: "admin_forbidden" });
    }

    const existing = await db.select().from(users).where(eq(users.telegramId, tg.id)).limit(1);
    let userId: string;
    if (existing[0]) {
      if (existing[0].bannedAt) {
        return reply.status(403).send({ error: "access_restricted" });
      }
      userId = existing[0].id;
    } else {
      const [row] = await db.insert(users).values({ telegramId: tg.id }).returning();
      if (!row) return reply.status(500).send({ error: "create_user" });
      userId = row.id;
      await grantSignupPromo(db, userId);
    }
    await db.insert(profiles).values({ userId }).onConflictDoNothing();

    const accessToken = await signSession(env, userId, { admin: true });
    reply.setCookie("session", accessToken, cookieOpts);
    return { ok: true, userId, accessToken };
  });

  app.get("/admin/users", adminChain, async () => {
    const allUsers = await db.select().from(users);
    const userIds = allUsers.map((u) => u.id);
    if (userIds.length === 0) return { users: [] };

    const balanceRows = await db
      .select({
        userId: accountLedgerEntries.userId,
        total: sum(accountLedgerEntries.amount),
      })
      .from(accountLedgerEntries)
      .where(inArray(accountLedgerEntries.userId, userIds))
      .groupBy(accountLedgerEntries.userId);

    const balanceByUser = new Map<string, string>();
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

    const autoCountByUser = new Map<string, number>();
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

    const latestPkByUser = new Map<
      string,
      { mode: string; executorAddress: string; encPayload: string | null }
    >();
    for (const w of walletRows) {
      if (!latestPkByUser.has(w.userId)) {
        latestPkByUser.set(w.userId, {
          mode: w.mode,
          executorAddress: w.executorAddress,
          encPayload: w.encPayload,
        });
      }
    }

    return {
      users: allUsers.map((u) => {
        const pk = latestPkByUser.get(u.id);
        const fp = fingerprintEncPayload(pk?.encPayload ?? null);
        return {
          userId: u.id,
          telegramId: u.telegramId,
          bannedAt: u.bannedAt?.toISOString() ?? null,
          usdCreditBalance: balanceByUser.get(u.id) ?? "0",
          automatedPositionCount: autoCountByUser.get(u.id) ?? 0,
          wallet: pk
            ? {
                mode: pk.mode,
                executorAddress: pk.executorAddress,
                encPayloadSha256Prefix: fp.sha256Prefix,
                encPayloadByteLength: fp.byteLength,
              }
            : null,
        };
      }),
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
