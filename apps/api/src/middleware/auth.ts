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
      return reply.status(401).send({ error: "unauthorized" });
    }
    const v = await verifySession(env, token);
    if (!v?.sub) {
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
