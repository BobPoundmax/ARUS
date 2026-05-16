import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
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

/** Use after `requireUser`. Allows only JWT with `adm` claim (admin Telegram auth). */
export function makeRequireAdmin() {
  return async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    if (!req.userIsAdmin) {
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
