import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import Fastify from "fastify";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });
dotenv.config({ path: path.join(__dirname, "../../../.env.local") });
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { and, desc, eq, isNull } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { isAddress } from "viem";
import { z } from "zod";
import { jobs, positions, profiles, users, wallets } from "./db/schema.js";
import { createDb } from "./db/client.js";
import { loadEnv } from "./lib/env.js";
import { signSession } from "./lib/jwt.js";
import { encryptPrivateKey } from "./lib/pkCrypto.js";
import { getPublicClient } from "./lib/rpc.js";
import { parseInitDataUser, validateTelegramInitData } from "./lib/telegram.js";
import { makeAuthMiddleware } from "./middleware/auth.js";
import { runWorkerTick } from "./worker/runTick.js";
import { runMigrations } from "./migrate.js";

const env = loadEnv();
if (process.env.RUN_MIGRATIONS === "1") {
  await runMigrations(env.DATABASE_URL);
}
const db = createDb(env);
const requireUser = makeAuthMiddleware(env);

const app = Fastify({ logger: true });

await app.register(cookie);
await app.register(cors, {
  origin: env.CORS_ORIGIN,
  credentials: true,
});

const cookieOpts = {
  path: "/",
  httpOnly: true,
  sameSite: "lax" as const,
  secure: env.NODE_ENV === "production",
  maxAge: 60 * 60 * 24 * 7,
};

app.get("/health", async () => ({ ok: true, service: "arus-api" }));

app.post("/auth/telegram", async (req, reply) => {
  const body = z.object({ initData: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!validateTelegramInitData(body.data.initData, env.TELEGRAM_BOT_TOKEN)) {
    return reply.status(401).send({ error: "invalid_init_data" });
  }
  const tg = parseInitDataUser(body.data.initData);
  if (!tg?.id) return reply.status(400).send({ error: "no_user" });

  const existing = await db.select().from(users).where(eq(users.telegramId, tg.id)).limit(1);
  let userId: string;
  if (existing[0]) {
    userId = existing[0].id;
  } else {
    const [row] = await db.insert(users).values({ telegramId: tg.id }).returning();
    if (!row) return reply.status(500).send({ error: "create_user" });
    userId = row.id;
  }
  await db.insert(profiles).values({ userId }).onConflictDoNothing();

  const token = await signSession(env, userId);
  reply.setCookie("session", token, cookieOpts);
  return { ok: true, userId };
});

app.get("/me", { preHandler: requireUser }, async (req) => {
  const [p] = await db.select().from(profiles).where(eq(profiles.userId, req.userId!)).limit(1);
  const w = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .limit(1);
  return {
    profile: p ?? null,
    wallet: w[0]
      ? { mode: w[0].mode, executorAddress: w[0].executorAddress }
      : null,
  };
});

const patchMe = z.object({
  uiDefaultChainId: z.number().optional(),
  locale: z.string().optional(),
  utilizationPercent: z.number().min(0).max(100).optional(),
});

app.patch("/me", { preHandler: requireUser }, async (req, reply) => {
  const body = patchMe.safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (
    body.data.uiDefaultChainId === undefined &&
    body.data.locale === undefined &&
    body.data.utilizationPercent === undefined
  ) {
    return { ok: true };
  }
  const set: Record<string, unknown> = {};
  if (body.data.uiDefaultChainId !== undefined) set.uiDefaultChainId = body.data.uiDefaultChainId;
  if (body.data.locale !== undefined) set.locale = body.data.locale;
  if (body.data.utilizationPercent !== undefined) set.utilizationPercent = body.data.utilizationPercent;
  await db
    .insert(profiles)
    .values({
      userId: req.userId!,
      uiDefaultChainId: body.data.uiDefaultChainId ?? 8453,
      locale: body.data.locale ?? "en",
      utilizationPercent: body.data.utilizationPercent ?? 50,
    })
    .onConflictDoUpdate({
      target: profiles.userId,
      set,
    });
  return { ok: true };
});

app.post("/wallet/wc", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({ sessionJson: z.string().min(1), executorAddress: z.string() })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!isAddress(body.data.executorAddress)) return reply.status(400).send({ error: "bad_address" });
  await db
    .update(wallets)
    .set({ revokedAt: new Date() })
    .where(and(eq(wallets.userId, req.userId!), eq(wallets.mode, "wc")));
  await db.insert(wallets).values({
    userId: req.userId!,
    mode: "wc",
    executorAddress: body.data.executorAddress,
    encPayload: body.data.sessionJson,
    wcSessionRef: "wc",
  });
  return { ok: true };
});

app.delete("/wallet/wc", { preHandler: requireUser }, async (req) => {
  await db
    .update(wallets)
    .set({ revokedAt: new Date() })
    .where(and(eq(wallets.userId, req.userId!), eq(wallets.mode, "wc")));
  return { ok: true };
});

app.post("/wallet/pk", { preHandler: requireUser }, async (req, reply) => {
  const body = z.object({ privateKey: z.string().min(32) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  let pk = body.data.privateKey.trim();
  if (!pk.startsWith("0x")) pk = `0x${pk}`;
  const account = privateKeyToAccount(pk as `0x${string}`);
  const enc = encryptPrivateKey(pk, env.PK_ENCRYPTION_KEY);
  await db
    .update(wallets)
    .set({ revokedAt: new Date() })
    .where(and(eq(wallets.userId, req.userId!), eq(wallets.mode, "pk")));
  await db.insert(wallets).values({
    userId: req.userId!,
    mode: "pk",
    executorAddress: account.address,
    encPayload: enc,
  });
  return { ok: true, executorAddress: account.address };
});

app.get("/positions", { preHandler: requireUser }, async (req) => {
  const list = await db
    .select()
    .from(positions)
    .where(eq(positions.userId, req.userId!))
    .orderBy(desc(positions.createdAt));
  return { positions: list };
});

app.post("/positions/discover", { preHandler: requireUser }, async (req, reply) => {
  const body = z.object({ chainId: z.number(), address: z.string() }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!isAddress(body.data.address)) return reply.status(400).send({ error: "bad_address" });
  const client = getPublicClient(body.data.chainId, env);
  const balance = await client.getBalance({ address: body.data.address as `0x${string}` });
  return { address: body.data.address, nativeWei: balance.toString(), positionsFound: 0 };
});

app.post("/positions", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      chainId: z.number(),
      nftTokenId: z.string(),
      label: z.string().optional(),
    })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const [row] = await db
    .insert(positions)
    .values({
      userId: req.userId!,
      chainId: body.data.chainId,
      nftTokenId: body.data.nftTokenId,
      label: body.data.label ?? "",
    })
    .returning();
  return { position: row };
});

app.get("/positions/:id", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!p) return reply.status(404).send({ error: "not_found" });
  return { position: p };
});

app.patch("/positions/:id", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const body = z
    .object({ label: z.string().optional(), automation: z.record(z.unknown()).optional() })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const upd: { label?: string; automation?: Record<string, unknown> } = {};
  if (body.data.label !== undefined) upd.label = body.data.label;
  if (body.data.automation !== undefined) upd.automation = body.data.automation;
  if (Object.keys(upd).length === 0) return { ok: true };
  await db
    .update(positions)
    .set(upd)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)));
  return { ok: true };
});

async function enqueuePositionJob(userId: string, positionId: string, type: string) {
  const [job] = await db
    .insert(jobs)
    .values({ type, positionId, userId, status: "pending", runAfter: new Date() })
    .returning();
  return { job };
}

app.post("/positions/:id/sync", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!p) return reply.status(404).send({ error: "not_found" });
  return enqueuePositionJob(req.userId!, id, "sync");
});

app.post("/tx/notify", { preHandler: requireUser }, async (req, reply) => {
  const body = z.object({ txHash: z.string(), chainId: z.number() }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  return { ok: true, received: body.data };
});

app.post("/internal/worker/tick", async (req, reply) => {
  const secret = req.headers["x-internal-token"];
  if (secret !== env.INTERNAL_WORKER_SECRET) {
    return reply.status(403).send({ error: "forbidden" });
  }
  const result = await runWorkerTick(db);
  return result;
});

const pollMs = Number(process.env.WORKER_POLL_MS ?? "0");
if (pollMs > 0) {
  setInterval(() => {
    void runWorkerTick(db).catch((e) => app.log.error(e));
  }, pollMs);
}

const port = env.PORT;
await app.listen({ port, host: "0.0.0.0" });
app.log.info(`ARUS API listening on ${port}`);
