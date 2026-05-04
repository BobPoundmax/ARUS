import type { FastifyReply, FastifyRequest } from "fastify";
import { verifySession } from "../lib/jwt.js";
import type { Env } from "../lib/env.js";
declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
  }
}

export function makeAuthMiddleware(env: Env) {
  return async function authMiddleware(req: FastifyRequest, reply: FastifyReply) {
    const token = req.cookies.session;
    if (!token) {
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
        body: JSON.stringify({
          sessionId: "3edf85",
          runId: "pre-fix",
          hypothesisId: "H1",
          location: "apps/api/src/middleware/auth.ts:14",
          message: "auth middleware missing session cookie",
          data: {},
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      return reply.status(401).send({ error: "unauthorized" });
    }
    const v = await verifySession(env, token);
    if (!v?.sub) {
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
        body: JSON.stringify({
          sessionId: "3edf85",
          runId: "pre-fix",
          hypothesisId: "H1",
          location: "apps/api/src/middleware/auth.ts:18",
          message: "auth middleware invalid session token",
          data: {},
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      return reply.status(401).send({ error: "unauthorized" });
    }
    req.userId = v.sub;
  };
}

export async function optionalUser(
  env: Env,
  req: FastifyRequest,
): Promise<string | undefined> {
  const token = req.cookies.session;
  if (!token) return undefined;
  const v = await verifySession(env, token);
  return v?.sub;
}
