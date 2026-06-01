import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { isAdminOperator } from "../admin/isAdminOperator.js";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { isUserBanned } from "../lib/banPolicy.js";
import type { Env } from "../lib/env.js";
import { verifySession } from "../lib/jwt.js";

declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
    userIsAdmin?: boolean;
  }
}

export function makeAuthMiddleware(env: Env, db: Db) {
  return async function authMiddleware(req: FastifyRequest, reply: FastifyReply) {
    const auth = req.headers.authorization;
    const bearer =
      typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
    const token = bearer || req.cookies.session;
    if (!token) {
      return reply.status(401).send({ error: "unauthorized" });
    }
    const v = await verifySession(env, token);
    if (!v?.sub) {
      return reply.status(401).send({ error: "unauthorized" });
    }
    if (!v.admin) {
      const [u] = await db
        .select({ bannedAt: users.bannedAt })
        .from(users)
        .where(eq(users.id, v.sub))
        .limit(1);
      if (isUserBanned(u?.bannedAt)) {
        return reply.status(403).send({ error: "access_restricted" });
      }
    }
    req.userId = v.sub;
    req.userIsAdmin = v.admin === true;
  };
}

/**
 * Use after `requireUser`. Requires the JWT `adm` claim AND re-verifies the operator
 * allowlist on every request, so a 7-day admin token stops working as soon as the
 * operator is removed from ADMIN_ALLOWED_TELEGRAM_IDS / ADMIN_ALLOWED_TELEGRAM_USERNAMES.
 */
export function makeRequireAdmin(env: Env, db: Db) {
  return async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    if (!req.userIsAdmin || !req.userId) {
      return reply.status(403).send({ error: "admin_forbidden" });
    }
    const [u] = await db
      .select({ telegramId: users.telegramId, telegramUsername: users.telegramUsername })
      .from(users)
      .where(eq(users.id, req.userId))
      .limit(1);
    if (!u || !isAdminOperator(env, { id: Number(u.telegramId), username: u.telegramUsername ?? undefined })) {
      return reply.status(403).send({ error: "admin_forbidden" });
    }
  };
}

export async function optionalUser(
  env: Env,
  req: FastifyRequest,
): Promise<string | undefined> {
  const auth = req.headers.authorization;
  const bearer =
    typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const token = bearer || req.cookies.session;
  if (!token) return undefined;
  const v = await verifySession(env, token);
  return v?.sub;
}
