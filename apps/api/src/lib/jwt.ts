import * as jose from "jose";
import type { Env } from "./env.js";

export async function signSession(env: Env, userId: string, opts?: { admin?: boolean }): Promise<string> {
  const payload: Record<string, unknown> = { sub: userId };
  if (opts?.admin) payload.adm = true;
  return new jose.SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(env.JWT_SECRET));
}

export async function verifySession(
  env: Env,
  token: string,
): Promise<{ sub: string; admin: boolean } | null> {
  try {
    const { payload } = await jose.jwtVerify(token, new TextEncoder().encode(env.JWT_SECRET));
    const sub = payload.sub;
    if (typeof sub !== "string") return null;
    return { sub, admin: payload.adm === true };
  } catch {
    return null;
  }
}
