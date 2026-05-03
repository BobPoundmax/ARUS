import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import Fastify from "fastify";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });
dotenv.config({ path: path.join(__dirname, "../../../.env.local") });
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { decodeFunctionData, isAddress, type Chain, type Hex, type WalletClient } from "viem";
import { z } from "zod";
import { jobs, positions, profiles, users, walletNativeBalances, wallets } from "./db/schema.js";
import { createDb } from "./db/client.js";
import { loadEnv } from "./lib/env.js";
import { signSession } from "./lib/jwt.js";
import { decryptPrivateKey, encryptPrivateKey } from "./lib/pkCrypto.js";
import {
  SUPPORTED_CHAIN_IDS,
  STANDARD_UNISWAP_V3_FEE_TIERS,
  getTokenBySymbol,
  getUniswapV3Addresses,
  type TokenSymbol,
} from "@arus/contracts";
import { AUTO_REBALANCE_FALLBACK_BUFFER_TICKS } from "@arus/domain";
import { getChain, getPublicClient, getWalletClient } from "./lib/rpc.js";
import { parseInitDataUser, validateTelegramInitData } from "./lib/telegram.js";
import { makeAuthMiddleware } from "./middleware/auth.js";
import {
  encodeApproveCalldata,
  encodeBurnCalldata,
  encodeCollectCalldata,
  encodeDecreaseLiquidityCalldata,
  encodeExactInputSingleCalldata,
  encodeMintCalldata,
} from "./services/uniswap/calldata.js";
import { discoverNpmTokenIds } from "./services/uniswap/discover.js";
import { extractMintedNpmTokenId } from "./services/uniswap/mintFromReceipt.js";
import { collectMissingOwnedActivePositionIds } from "./services/uniswap/positionStatus.js";
import { readPositionSnapshot } from "./services/uniswap/readPosition.js";
import { syncPositionFromChain } from "./services/uniswap/syncPosition.js";
import { buildRebalanceTxCalls, type RebalanceEncodedCall } from "./services/uniswap/rebalanceCalls.js";
import { prepareExactInSwapForMint } from "./services/uniswap/swapPrepare.js";
import { runWorkerTick } from "./worker/runTick.js";
import { runMigrations } from "./migrate.js";
import { erc20Abi, factoryAbi, npmAbi, poolAbi, quoterV2Abi } from "./services/uniswap/abis.js";

const env = loadEnv();
if (process.env.RUN_MIGRATIONS === "1") {
  await runMigrations(env.DATABASE_URL);
}
const db = createDb(env);
const requireUser = makeAuthMiddleware(env);

/** Strict 32-byte secp256k1 private key hex (with or without 0x). */
function normalizePrivateKeyInput(raw: string): { ok: true; pk: `0x${string}` } | { ok: false } {
  const s = raw.trim();
  const hex = s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return { ok: false };
  return { ok: true, pk: `0x${hex.toLowerCase()}` as `0x${string}` };
}

/** Sequential PK sends must pass explicit nonces; otherwise RPC can reuse the same nonce before prior txs land → replacement underpriced. */
async function sendPkTxWithExplicitNonce(
  walletClient: WalletClient,
  account: ReturnType<typeof privateKeyToAccount>,
  chain: Chain,
  tx: {
    to: `0x${string}`;
    data: `0x${string}`;
    value: bigint;
    nonce: number;
    gas: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  },
): Promise<`0x${string}`> {
  return walletClient.sendTransaction({
    account,
    chain,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    nonce: tx.nonce,
    gas: tx.gas,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
  });
}

async function revokeAllActiveWalletsForUser(userId: string) {
  await db
    .update(wallets)
    .set({ revokedAt: new Date() })
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)));
}

async function getActiveWalletForUser(userId: string) {
  const [wallet] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  return wallet ?? null;
}

const TOKEN_SYMBOLS = ["WETH", "WBTC", "USDC", "USDT"] as const satisfies readonly TokenSymbol[];
const EXECUTE_GAS_BUFFER_BPS = 2_500n; // +25%
const EXECUTE_GAS_BUFFER_FLOOR = 25_000n;

function isTokenSymbol(s: string): s is TokenSymbol {
  return (TOKEN_SYMBOLS as readonly string[]).includes(s);
}

/** Uniswap v3: token0 < token1 (lowercase hex). */
function sortTokensLowercase(a: `0x${string}`, b: `0x${string}`): [`0x${string}`, `0x${string}`] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

async function refreshAndStoreNativeBalance(userId: string, walletId: string, address: string, chainId: number) {
  const client = getPublicClient(chainId, env);
  const balance = await client.getBalance({ address: address as `0x${string}` });
  const now = new Date();
  const [saved] = await db
    .insert(walletNativeBalances)
    .values({
      userId,
      walletId,
      chainId,
      nativeWei: balance.toString(),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [walletNativeBalances.walletId, walletNativeBalances.chainId],
      set: {
        userId,
        nativeWei: balance.toString(),
        updatedAt: now,
      },
    })
    .returning({
      nativeWei: walletNativeBalances.nativeWei,
      updatedAt: walletNativeBalances.updatedAt,
    });
  return { nativeWei: balance.toString(), updatedAt: saved?.updatedAt ?? now };
}

const app = Fastify({ logger: true });

await app.register(cookie);
await app.register(cors, {
  origin: env.CORS_ORIGIN,
  credentials: true,
});

const isProd = env.NODE_ENV === "production";
const cookieOpts = {
  path: "/",
  httpOnly: true,
  sameSite: (isProd ? "none" : "lax") as "none" | "lax",
  secure: isProd,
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
  const w = await getActiveWalletForUser(req.userId!);
  return {
    profile: p ?? null,
    wallet: w
      ? { mode: w.mode, executorAddress: w.executorAddress }
      : null,
  };
});

const patchMe = z.object({
  uiDefaultChainId: z.number().int().optional(),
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
  if (
    body.data.uiDefaultChainId !== undefined &&
    !(SUPPORTED_CHAIN_IDS as readonly number[]).includes(body.data.uiDefaultChainId)
  ) {
    return reply.status(400).send({ error: "unsupported_chain" });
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
  await revokeAllActiveWalletsForUser(req.userId!);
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
  const body = z.object({ privateKey: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const normalized = normalizePrivateKeyInput(body.data.privateKey);
  if (!normalized.ok) return reply.status(400).send({ error: "invalid_private_key" });
  let account;
  try {
    account = privateKeyToAccount(normalized.pk);
  } catch {
    return reply.status(400).send({ error: "invalid_private_key" });
  }
  const enc = encryptPrivateKey(normalized.pk, env.PK_ENCRYPTION_KEY);
  await revokeAllActiveWalletsForUser(req.userId!);
  const [wallet] = await db
    .insert(wallets)
    .values({
      userId: req.userId!,
      mode: "pk",
      executorAddress: account.address,
      encPayload: enc,
    })
    .returning({
      id: wallets.id,
      executorAddress: wallets.executorAddress,
    });

  const [profile] = await db
    .select({ uiDefaultChainId: profiles.uiDefaultChainId })
    .from(profiles)
    .where(eq(profiles.userId, req.userId!))
    .limit(1);
  const chainId = profile?.uiDefaultChainId ?? 8453;
  let nativeBalanceRefreshed = false;
  if (
    wallet &&
    (SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId) &&
    isAddress(wallet.executorAddress)
  ) {
    try {
      await refreshAndStoreNativeBalance(req.userId!, wallet.id, wallet.executorAddress, chainId);
      nativeBalanceRefreshed = true;
    } catch (e) {
      app.log.warn(
        { err: e, userId: req.userId, chainId },
        "native balance refresh failed after wallet import",
      );
    }
  }
  return { ok: true, executorAddress: account.address, nativeBalanceRefreshed };
});

app.delete("/wallet/pk", { preHandler: requireUser }, async (req) => {
  await db
    .update(wallets)
    .set({ revokedAt: new Date() })
    .where(and(eq(wallets.userId, req.userId!), eq(wallets.mode, "pk")));
  return { ok: true };
});

app.get("/wallet/native-balance", { preHandler: requireUser }, async (req, reply) => {
  const query = z.object({ chainId: z.coerce.number().int() }).safeParse(req.query);
  if (!query.success) return reply.status(400).send({ error: "invalid_query" });
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(query.data.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  const wallet = await getActiveWalletForUser(req.userId!);
  if (!wallet) return reply.status(400).send({ error: "no_wallet" });
  const [saved] = await db
    .select({
      nativeWei: walletNativeBalances.nativeWei,
      updatedAt: walletNativeBalances.updatedAt,
    })
    .from(walletNativeBalances)
    .where(
      and(
        eq(walletNativeBalances.walletId, wallet.id),
        eq(walletNativeBalances.chainId, query.data.chainId),
      ),
    )
    .limit(1);
  return {
    chainId: query.data.chainId,
    executorAddress: wallet.executorAddress,
    nativeWei: saved?.nativeWei ?? null,
    updatedAt: saved?.updatedAt ?? null,
  };
});

app.post("/wallet/native-balance/refresh", { preHandler: requireUser }, async (req, reply) => {
  const body = z.object({ chainId: z.number().int() }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(body.data.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  const wallet = await getActiveWalletForUser(req.userId!);
  if (!wallet) return reply.status(400).send({ error: "no_wallet" });
  let refreshed;
  try {
    refreshed = await refreshAndStoreNativeBalance(
      req.userId!,
      wallet.id,
      wallet.executorAddress,
      body.data.chainId,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_balance_failed", detail: msg });
  }
  return {
    chainId: body.data.chainId,
    executorAddress: wallet.executorAddress,
    nativeWei: refreshed.nativeWei,
    updatedAt: refreshed.updatedAt,
  };
});

const ZERO_POOL = "0x0000000000000000000000000000000000000000" as const;

app.get("/positions/available-fees", { preHandler: requireUser }, async (req, reply) => {
  const query = z
    .object({
      chainId: z.coerce.number().int(),
      tokenA: z.string().min(1),
      tokenB: z.string().min(1),
    })
    .safeParse(req.query);
  if (!query.success) return reply.status(400).send({ error: "invalid_query" });
  const { chainId, tokenA, tokenB } = query.data;
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isTokenSymbol(tokenA) || !isTokenSymbol(tokenB)) {
    return reply.status(400).send({ error: "bad_token_symbol" });
  }
  if (tokenA === tokenB) return reply.status(400).send({ error: "same_token" });

  const infoA = getTokenBySymbol(chainId, tokenA);
  const infoB = getTokenBySymbol(chainId, tokenB);
  if (!infoA || !infoB) return reply.status(400).send({ error: "token_not_on_chain" });

  const [token0, token1] = sortTokensLowercase(infoA.address, infoB.address);
  const { factory } = getUniswapV3Addresses(chainId);
  const client = getPublicClient(chainId, env);

  try {
    const poolAddresses = await Promise.all(
      STANDARD_UNISWAP_V3_FEE_TIERS.map((fee) =>
        client.readContract({
          address: factory,
          abi: factoryAbi,
          functionName: "getPool",
          args: [token0, token1, fee],
        }),
      ),
    );
    const fees: number[] = [];
    for (let i = 0; i < STANDARD_UNISWAP_V3_FEE_TIERS.length; i++) {
      const pool = poolAddresses[i];
      if (pool && pool.toLowerCase() !== ZERO_POOL.toLowerCase()) {
        fees.push(STANDARD_UNISWAP_V3_FEE_TIERS[i]);
      }
    }
    fees.sort((a, b) => b - a);
    return { chainId, tokenA, tokenB, fees };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_available_fees_failed", detail: msg });
  }
});

app.get("/positions/pool-state", { preHandler: requireUser }, async (req, reply) => {
  const query = z
    .object({
      chainId: z.coerce.number().int(),
      tokenA: z.string().min(1),
      tokenB: z.string().min(1),
      fee: z.coerce.number().int(),
    })
    .safeParse(req.query);
  if (!query.success) return reply.status(400).send({ error: "invalid_query" });
  const { chainId, tokenA, tokenB, fee } = query.data;
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isTokenSymbol(tokenA) || !isTokenSymbol(tokenB)) {
    return reply.status(400).send({ error: "bad_token_symbol" });
  }
  if (tokenA === tokenB) return reply.status(400).send({ error: "same_token" });

  const infoA = getTokenBySymbol(chainId, tokenA);
  const infoB = getTokenBySymbol(chainId, tokenB);
  if (!infoA || !infoB) return reply.status(400).send({ error: "token_not_on_chain" });

  const [token0, token1] = sortTokensLowercase(infoA.address, infoB.address);
  const { factory } = getUniswapV3Addresses(chainId);
  const client = getPublicClient(chainId, env);

  let pool: `0x${string}`;
  try {
    pool = await client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getPool",
      args: [token0, token1, fee],
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_pool_failed", detail: msg });
  }

  if (!pool || pool.toLowerCase() === ZERO_POOL.toLowerCase()) {
    return reply.status(404).send({ error: "pool_not_found" });
  }

  try {
    const slot0 = await client.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "slot0",
    });
    const tickSpacing = await client.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "tickSpacing",
    });
    const sqrtPriceX96 = slot0[0];
    const currentTick = Number(slot0[1]);
    return {
      chainId,
      pool,
      token0,
      token1,
      fee,
      sqrtPriceX96: sqrtPriceX96.toString(),
      currentTick,
      tickSpacing: Number(tickSpacing),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_pool_state_failed", detail: msg });
  }
});

app.get("/wallet/erc20-balances", { preHandler: requireUser }, async (req, reply) => {
  const query = z
    .object({
      chainId: z.coerce.number().int(),
      tokenA: z.string().min(1),
      tokenB: z.string().min(1),
    })
    .safeParse(req.query);
  if (!query.success) return reply.status(400).send({ error: "invalid_query" });
  const { chainId, tokenA, tokenB } = query.data;
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isTokenSymbol(tokenA) || !isTokenSymbol(tokenB)) {
    return reply.status(400).send({ error: "bad_token_symbol" });
  }
  if (tokenA === tokenB) return reply.status(400).send({ error: "same_token" });

  const infoA = getTokenBySymbol(chainId, tokenA);
  const infoB = getTokenBySymbol(chainId, tokenB);
  if (!infoA || !infoB) return reply.status(400).send({ error: "token_not_on_chain" });

  const wallet = await getActiveWalletForUser(req.userId!);
  if (!wallet) return reply.status(400).send({ error: "no_wallet" });
  if (!isAddress(wallet.executorAddress)) return reply.status(400).send({ error: "bad_executor" });

  const [token0, token1] = sortTokensLowercase(infoA.address, infoB.address);
  const owner = wallet.executorAddress as `0x${string}`;
  const client = getPublicClient(chainId, env);

  try {
    const [balance0, balance1] = await Promise.all([
      client.readContract({
        address: token0,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      }),
      client.readContract({
        address: token1,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      }),
    ]);
    return {
      chainId,
      executorAddress: wallet.executorAddress,
      token0,
      token1,
      balance0: balance0.toString(),
      balance1: balance1.toString(),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_balance_failed", detail: msg });
  }
});

app.get("/positions", { preHandler: requireUser }, async (req, reply) => {
  const query = z
    .object({ chainId: z.coerce.number().int().optional() })
    .safeParse(req.query);
  if (!query.success) return reply.status(400).send({ error: "invalid_query" });

  const whereExpr =
    query.data.chainId !== undefined
      ? and(
          eq(positions.userId, req.userId!),
          eq(positions.chainId, query.data.chainId),
          ne(positions.status, "closed"),
        )
      : and(eq(positions.userId, req.userId!), ne(positions.status, "closed"));

  const list = await db
    .select()
    .from(positions)
    .where(whereExpr)
    .orderBy(desc(positions.createdAt));

  // Enrich each position with the latest sync job so the UI can surface
  // sync failures (e.g. RPC errors) without exposing the raw jobs table.
  const positionIds = list.map((p) => p.id);
  const lastSyncJobByPositionId: Record<
    string,
    { status: string; lastError: string | null; updatedAt: Date }
  > = {};
  if (positionIds.length > 0) {
    const jobRows = await db
      .select({
        positionId: jobs.positionId,
        status: jobs.status,
        lastError: jobs.lastError,
        updatedAt: jobs.updatedAt,
      })
      .from(jobs)
      .where(
        and(
          eq(jobs.userId, req.userId!),
          eq(jobs.type, "sync"),
          inArray(jobs.positionId, positionIds),
        ),
      )
      .orderBy(desc(jobs.updatedAt));
    for (const row of jobRows) {
      if (!row.positionId) continue;
      if (lastSyncJobByPositionId[row.positionId]) continue;
      lastSyncJobByPositionId[row.positionId] = {
        status: row.status,
        lastError: row.lastError,
        updatedAt: row.updatedAt,
      };
    }
  }

  return {
    positions: list.map((p) => ({
      ...p,
      lastSyncJob: lastSyncJobByPositionId[p.id] ?? null,
    })),
  };
});

app.post("/positions/discover", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      chainId: z.number(),
      address: z.string(),
      lastMintTxHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
    })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!isAddress(body.data.address)) return reply.status(400).send({ error: "bad_address" });
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(body.data.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w || w.executorAddress.toLowerCase() !== body.data.address.toLowerCase()) {
    return reply.status(400).send({ error: "address_not_executor" });
  }
  const client = getPublicClient(body.data.chainId, env);
  const addr = body.data.address as `0x${string}`;
  const balance = await client.getBalance({ address: addr });
  let mintedTokenId: bigint | null = null;
  if (body.data.lastMintTxHash) {
    try {
      mintedTokenId = await extractMintedNpmTokenId(
        client,
        body.data.chainId,
        body.data.lastMintTxHash as Hex,
        addr,
      );
    } catch {
      mintedTokenId = null;
    }
  }
  const mintedTokenIdStr = mintedTokenId !== null ? mintedTokenId.toString() : null;
  let tokenIds: bigint[];
  try {
    tokenIds = await discoverNpmTokenIds(client, body.data.chainId, addr);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "rpc_discover_failed", detail: msg });
  }
  let inserted = 0;
  const ownedTokenIds = new Set(tokenIds.map((t) => t.toString()));
  const existingRows = await db
    .select({
      id: positions.id,
      nftTokenId: positions.nftTokenId,
      status: positions.status,
    })
    .from(positions)
    .where(and(eq(positions.userId, req.userId!), eq(positions.chainId, body.data.chainId)));
  const positionIdsToClose = collectMissingOwnedActivePositionIds(existingRows, ownedTokenIds);
  if (positionIdsToClose.length > 0) {
    await db
      .update(positions)
      .set({ status: "closed" })
      .where(
        and(
          eq(positions.userId, req.userId!),
          eq(positions.chainId, body.data.chainId),
          inArray(positions.id, positionIdsToClose),
        ),
      );
  }
  for (const tid of tokenIds) {
    const nftTokenId = tid.toString();
    const existing = await db
      .select({ id: positions.id })
      .from(positions)
      .where(
        and(
          eq(positions.userId, req.userId!),
          eq(positions.chainId, body.data.chainId),
          eq(positions.nftTokenId, nftTokenId),
        ),
      )
      .limit(1);
    if (existing[0]) continue;
    let automation: Record<string, unknown> | undefined;
    if (mintedTokenIdStr !== null && nftTokenId === mintedTokenIdStr) {
      try {
        const snap = await readPositionSnapshot(client, body.data.chainId, tid);
        if (snap.poolTick !== null) {
          automation = {
            arusMintAutoDefaults: {
              ticksBelowPrice: Math.max(0, snap.poolTick - snap.tickLower),
              ticksAbovePrice: Math.max(0, snap.tickUpper - snap.poolTick),
              bufferTicks: AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
            },
          };
        }
      } catch {
        /* insert without mint defaults */
      }
    }
    await db.insert(positions).values({
      userId: req.userId!,
      chainId: body.data.chainId,
      nftTokenId,
      label: "",
      ...(automation ? { automation } : {}),
    });
    inserted += 1;
  }
  return {
    address: body.data.address,
    nativeWei: balance.toString(),
    positionsFound: tokenIds.length,
    positionsInserted: inserted,
    nftTokenIds: tokenIds.map((t) => t.toString()),
  };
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
  const autoRebalanceSchema = z
    .object({
      enabled: z.boolean().optional(),
      bufferTicks: z.number().int().min(0).optional(),
      ticksBelowPrice: z.number().int().min(0).optional(),
      ticksAbovePrice: z.number().int().min(0).optional(),
      preMintSwapMode: z.enum(["heuristic", "exact"]).optional(),
    })
    .passthrough();
  const automationSchema = z
    .record(z.unknown())
    .superRefine((value, ctx) => {
      if (!Object.prototype.hasOwnProperty.call(value, "autoRebalance")) return;
      const parsed = autoRebalanceSchema.safeParse(value.autoRebalance);
      if (!parsed.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "invalid_auto_rebalance",
          path: ["autoRebalance"],
        });
      }
    });
  const body = z
    .object({ label: z.string().optional(), automation: automationSchema.optional() })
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

  // Sync inline so the UI sees fresh on-chain data right after the call,
  // without depending on a background worker tick. Record the outcome as
  // a job row so lastSyncJob surfaces errors in the listing endpoint.
  const [job] = await db
    .insert(jobs)
    .values({
      type: "sync",
      positionId: id,
      userId: req.userId!,
      status: "running",
      runAfter: new Date(),
    })
    .returning();
  try {
    await syncPositionFromChain(db, env, p);
    const [completed] = await db
      .update(jobs)
      .set({ status: "completed", updatedAt: new Date(), lastError: null })
      .where(eq(jobs.id, job.id))
      .returning();
    return { job: completed ?? job };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const [failed] = await db
      .update(jobs)
      .set({
        status: "failed",
        attempts: job.attempts + 1,
        lastError: msg,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id))
      .returning();
    return reply.status(502).send({ error: "sync_failed", detail: msg, job: failed ?? job });
  }
});

/** Build calldata; response shape depends on active wallet mode (WC vs PK). */
app.post("/positions/:id/prepare", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const body = z.object({ operation: z.enum(["collect", "close", "rebalance", "burn"]) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!p) return reply.status(404).send({ error: "not_found" });
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w) return reply.status(400).send({ error: "no_wallet" });
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(p.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }

  const recipient = w.executorAddress as `0x${string}`;
  const tokenId = BigInt(p.nftTokenId);

  if (body.data.operation === "collect") {
    if (w.mode === "pk") {
      return { mode: "pk" as const, operation: "collect" as const, chainId: p.chainId };
    }
    const call = encodeCollectCalldata(p.chainId, tokenId, recipient);
    return {
      mode: "wc" as const,
      calls: [{ chainId: call.chainId, to: call.to, data: call.data, value: call.value.toString() }],
    };
  }

  const automation = p.automation && typeof p.automation === "object" ? (p.automation as Record<string, unknown>) : null;
  const syncSnapshot = automation?.syncSnapshot && typeof automation.syncSnapshot === "object" ? (automation.syncSnapshot as Record<string, unknown>) : null;
  if (!syncSnapshot) return reply.status(400).send({ error: "missing_sync_snapshot" });

  if (body.data.operation === "close") {
    if (w.mode === "pk") {
      return { mode: "pk" as const, operation: "close" as const, chainId: p.chainId };
    }

    const liquidity = BigInt(String(syncSnapshot.liquidity ?? "0"));
    const decrease = encodeDecreaseLiquidityCalldata(p.chainId, tokenId, liquidity, 0n, 0n);
    const collect = encodeCollectCalldata(p.chainId, tokenId, recipient);
    const burn = encodeBurnCalldata(p.chainId, tokenId);

    return {
      mode: "wc" as const,
      calls: [
        { chainId: decrease.chainId, to: decrease.to, data: decrease.data, value: decrease.value.toString() },
        { chainId: collect.chainId, to: collect.to, data: collect.data, value: collect.value.toString() },
        { chainId: burn.chainId, to: burn.to, data: burn.data, value: burn.value.toString() },
      ],
    };
  }

  if (body.data.operation === "rebalance") {
    if (w.mode === "pk") {
      return { mode: "pk" as const, operation: "rebalance" as const, chainId: p.chainId };
    }

    const publicClient = getPublicClient(p.chainId, env);
    const built = await buildRebalanceTxCalls(publicClient, {
      chainId: p.chainId,
      recipient,
      nftTokenId: tokenId,
      automation: p.automation,
    });
    if (!("calls" in built)) {
      return reply.status(400).send({ error: built.error, detail: built.detail });
    }

    return {
      mode: "wc" as const,
      calls: built.calls.map((c) => ({
        chainId: c.chainId,
        to: c.to,
        data: c.data,
        value: c.value.toString(),
      })),
    };
  }

  if (body.data.operation === "burn") {
    const liquidity = BigInt(String(syncSnapshot.liquidity ?? "0"));
    const owed0 = BigInt(String(syncSnapshot.tokensOwed0 ?? "0"));
    const owed1 = BigInt(String(syncSnapshot.tokensOwed1 ?? "0"));
    if (liquidity > 0n || owed0 > 0n || owed1 > 0n) {
      return reply.status(400).send({ error: "burn_not_cleared" });
    }
    if (w.mode === "pk") {
      return { mode: "pk" as const, operation: "burn" as const, chainId: p.chainId };
    }
    const burn = encodeBurnCalldata(p.chainId, tokenId);
    return {
      mode: "wc" as const,
      calls: [{ chainId: burn.chainId, to: burn.to, data: burn.data, value: burn.value.toString() }],
    };
  }

  return reply.status(400).send({ error: "unsupported_operation" });
});

/** PK mode: decrypt, sign, and broadcast (user-initiated only). */
app.post("/positions/:id/execute", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const body = z.object({ operation: z.enum(["collect", "close", "rebalance", "burn"]) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!p) return reply.status(404).send({ error: "not_found" });
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w || w.mode !== "pk" || !w.encPayload) {
    return reply.status(400).send({ error: "pk_wallet_required" });
  }
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(p.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  let pkHex: `0x${string}`;
  try {
    pkHex = decryptPrivateKey(w.encPayload, env.PK_ENCRYPTION_KEY) as `0x${string}`;
  } catch {
    return reply.status(500).send({ error: "decrypt_failed" });
  }
  let derived;
  try {
    derived = privateKeyToAccount(pkHex);
  } catch {
    return reply.status(500).send({ error: "invalid_stored_key" });
  }
  if (derived.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
    return reply.status(500).send({ error: "wallet_mismatch" });
  }

  const recipient = w.executorAddress as `0x${string}`;
  const tokenId = BigInt(p.nftTokenId);
  const chain = getChain(p.chainId);
  if (!chain) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }

  try {
    const walletClient = getWalletClient(p.chainId, env, pkHex);
    const publicClient = getPublicClient(p.chainId, env);

    if (body.data.operation === "collect") {
      const call = encodeCollectCalldata(p.chainId, tokenId, recipient);
      const hash = await walletClient.sendTransaction({
        account: derived,
        chain,
        to: call.to,
        data: call.data,
        value: call.value,
      });
      return { txHash: hash, chainId: p.chainId, operation: body.data.operation };
    }

    const automation = p.automation && typeof p.automation === "object" ? (p.automation as Record<string, unknown>) : null;
    const syncSnapshot =
      automation?.syncSnapshot && typeof automation.syncSnapshot === "object" ? (automation.syncSnapshot as Record<string, unknown>) : null;
    if (!syncSnapshot) return reply.status(400).send({ error: "missing_sync_snapshot" });

    if (body.data.operation === "burn") {
      const liquidity = BigInt(String(syncSnapshot.liquidity ?? "0"));
      const owed0 = BigInt(String(syncSnapshot.tokensOwed0 ?? "0"));
      const owed1 = BigInt(String(syncSnapshot.tokensOwed1 ?? "0"));
      if (liquidity > 0n || owed0 > 0n || owed1 > 0n) {
        return reply.status(400).send({ error: "burn_not_cleared" });
      }
      const burnCall = encodeBurnCalldata(p.chainId, tokenId);
      const fees = await publicClient.estimateFeesPerGas();
      let nonce = await publicClient.getTransactionCount({
        address: derived.address,
        blockTag: "latest",
      });
      const gas = await publicClient.estimateGas({
        account: derived.address,
        to: burnCall.to,
        data: burnCall.data,
        value: burnCall.value,
        nonce,
      });
      const gasBuffered = gas + (gas * EXECUTE_GAS_BUFFER_BPS) / 10_000n + EXECUTE_GAS_BUFFER_FLOOR;
      const hash = await sendPkTxWithExplicitNonce(walletClient, derived, chain, {
        to: burnCall.to,
        data: burnCall.data,
        value: burnCall.value,
        nonce,
        gas: gasBuffered,
        maxFeePerGas: fees.maxFeePerGas ?? 0n,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n,
      });
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: 2_000,
        timeout: 600_000,
      });
      if (receipt.status !== "success") {
        throw new Error(`chain_tx_reverted:${hash}`);
      }
      return { txHashes: [hash], chainId: p.chainId, operation: body.data.operation };
    }

    let txCalls: RebalanceEncodedCall[];
    if (body.data.operation === "close") {
      txCalls = [
        encodeDecreaseLiquidityCalldata(p.chainId, tokenId, BigInt(String(syncSnapshot.liquidity ?? "0")), 0n, 0n),
        encodeCollectCalldata(p.chainId, tokenId, recipient),
        encodeBurnCalldata(p.chainId, tokenId),
      ];
    } else {
      const built = await buildRebalanceTxCalls(publicClient, {
        chainId: p.chainId,
        recipient,
        nftTokenId: tokenId,
        automation: p.automation,
      });
      if (!("calls" in built)) {
        return reply.status(400).send({ error: built.error, detail: built.detail });
      }
      txCalls = built.calls;
    }

    const txHashes: string[] = [];
    let nonce = await publicClient.getTransactionCount({
      address: derived.address,
      blockTag: "latest",
    });
    for (let call of txCalls) {
      if (body.data.operation === "rebalance" && call.data.startsWith("0x88316456")) {
        try {
          const decoded = decodeFunctionData({ abi: npmAbi, data: call.data });
          if (decoded.functionName === "mint") {
            const m = decoded.args[0] as {
              token0: `0x${string}`;
              token1: `0x${string}`;
              fee: number;
              tickLower: number;
              tickUpper: number;
              amount0Desired: bigint;
              amount1Desired: bigint;
              amount0Min: bigint;
              amount1Min: bigint;
              recipient: `0x${string}`;
            };
            const npmAddr = getUniswapV3Addresses(p.chainId).nonfungiblePositionManager;
            const [bal0, bal1, alw0, alw1] = await Promise.all([
              publicClient.readContract({
                address: m.token0,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [recipient],
              }),
              publicClient.readContract({
                address: m.token1,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [recipient],
              }),
              publicClient.readContract({
                address: m.token0,
                abi: erc20Abi,
                functionName: "allowance",
                args: [recipient, npmAddr],
              }),
              publicClient.readContract({
                address: m.token1,
                abi: erc20Abi,
                functionName: "allowance",
                args: [recipient, npmAddr],
              }),
            ]);
            const def0 = m.amount0Desired > bal0 ? (m.amount0Desired - bal0).toString() : "0";
            const def1 = m.amount1Desired > bal1 ? (m.amount1Desired - bal1).toString() : "0";
            const shortAlw0 = m.amount0Desired > alw0 ? (m.amount0Desired - alw0).toString() : "0";
            const shortAlw1 = m.amount1Desired > alw1 ? (m.amount1Desired - alw1).toString() : "0";

            const capped0 = bal0 < m.amount0Desired ? bal0 : m.amount0Desired;
            const capped1 = bal1 < m.amount1Desired ? bal1 : m.amount1Desired;
            if (capped0 === 0n && capped1 === 0n) {
              return reply.status(400).send({
                error: "rebalance_mint_no_tokens",
                detail: "No token0/token1 balance left for mint after exit and swap; sync the position and retry.",
              });
            }
            if (capped0 !== m.amount0Desired || capped1 !== m.amount1Desired) {
              const remint = encodeMintCalldata(
                p.chainId,
                m.token0,
                m.token1,
                Number(m.fee),
                Number(m.tickLower),
                Number(m.tickUpper),
                capped0,
                capped1,
                0n,
                0n,
                m.recipient,
              );
              call = {
                chainId: remint.chainId,
                to: remint.to,
                data: remint.data,
                value: remint.value,
              };
            }

            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "e76683" },
              body: JSON.stringify({
                sessionId: "e76683",
                runId: capped0 !== m.amount0Desired || capped1 !== m.amount1Desired ? "post-fix" : "post-fix-uncapped",
                hypothesisId: "H1_H2_H4",
                location: "server.ts:execute:beforeMintTx",
                message:
                  capped0 !== m.amount0Desired || capped1 !== m.amount1Desired
                    ? "mint_capped_to_balance"
                    : "on-chain balance vs mint args",
                data: {
                  bal0: bal0.toString(),
                  bal1: bal1.toString(),
                  amount0Desired: m.amount0Desired.toString(),
                  amount1Desired: m.amount1Desired.toString(),
                  appliedAmount0: capped0.toString(),
                  appliedAmount1: capped1.toString(),
                  balanceShortfall0: def0,
                  balanceShortfall1: def1,
                  allowance0: alw0.toString(),
                  allowance1: alw1.toString(),
                  allowanceShortfall0: shortAlw0,
                  allowanceShortfall1: shortAlw1,
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
          }
        } catch {
          /* ignore decode/read errors for debug path */
        }
      }
      const fees = await publicClient.estimateFeesPerGas();
      const gas = await publicClient.estimateGas({
        account: derived.address,
        to: call.to,
        data: call.data,
        value: call.value,
        nonce,
      });
      const gasBuffered = gas + (gas * EXECUTE_GAS_BUFFER_BPS) / 10_000n + EXECUTE_GAS_BUFFER_FLOOR;

      const hash = await sendPkTxWithExplicitNonce(walletClient, derived, chain, {
        to: call.to,
        data: call.data,
        value: call.value,
        nonce,
        gas: gasBuffered,
        maxFeePerGas: fees.maxFeePerGas ?? 0n,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n,
      });
      txHashes.push(hash);
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: 2_000,
        timeout: 600_000,
      });
      if (receipt.status !== "success") {
        throw new Error(`chain_tx_reverted:${hash}`);
      }
      nonce += 1;
    }

    return { txHashes, chainId: p.chainId, operation: body.data.operation };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "tx_send_failed", detail: msg });
  }
});

/** Build calldata for create+mint (optionally with a pre-swap). */
app.post("/positions/mint/prepare", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      chainId: z.number().int(),
      token0: z.string(),
      token1: z.string(),
      fee: z.number().int(),
      tickLower: z.number().int(),
      tickUpper: z.number().int(),
      amount0Desired: z.coerce.bigint(),
      amount1Desired: z.coerce.bigint(),
      amount0Min: z.coerce.bigint().optional(),
      amount1Min: z.coerce.bigint().optional(),
      mint: z.boolean().optional(),
      swap: z
        .object({
          tokenIn: z.string().optional(),
          tokenOut: z.string().optional(),
          /** `exact_in`: client supplies `amountIn`; `exact_out` (default): Quoter sizes `amountIn` from `amountOutQuote`. */
          swapMode: z.enum(["exact_in", "exact_out"]).optional(),
          amountIn: z.coerce.bigint().optional(),
          amountOutQuote: z.coerce.bigint().optional(),
          slippageBps: z.number().int().min(0).max(10_000),
        })
        .superRefine((s, ctx) => {
          const mode = s.swapMode ?? "exact_out";
          if (mode === "exact_out") {
            if (s.amountOutQuote === undefined || s.amountOutQuote <= 0n) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, message: "amountOutQuote required for exact_out" });
            }
          } else {
            if (s.amountIn === undefined || s.amountIn <= 0n) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, message: "amountIn required for exact_in" });
            }
          }
        })
        .optional(),
    })
    .safeParse(req.body);

  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  const b = body.data;

  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(b.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isAddress(b.token0) || !isAddress(b.token1)) return reply.status(400).send({ error: "bad_token" });

  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w) return reply.status(400).send({ error: "no_wallet" });

  const recipient = w.executorAddress as `0x${string}`;
  const token0 = b.token0 as `0x${string}`;
  const token1 = b.token1 as `0x${string}`;
  const { nonfungiblePositionManager, swapRouter02, quoterV2 } = getUniswapV3Addresses(b.chainId);

  const amount0Min = b.amount0Min ?? 0n;
  const amount1Min = b.amount1Min ?? 0n;

  const calls: Array<{ chainId: number; to: `0x${string}`; data: `0x${string}`; value: string }> = [];

  if (b.swap) {
    const tokenIn = b.swap.tokenIn ?? token0;
    const tokenOut = b.swap.tokenOut ?? token1;
    const { slippageBps } = b.swap;
    if (!isAddress(tokenIn) || !isAddress(tokenOut)) {
      return reply.status(400).send({ error: "bad_swap_addresses" });
    }
    const tokenInAddr = tokenIn as `0x${string}`;
    const tokenOutAddr = tokenOut as `0x${string}`;
    const isValidPairDirection =
      (tokenInAddr.toLowerCase() === token0.toLowerCase() && tokenOutAddr.toLowerCase() === token1.toLowerCase()) ||
      (tokenInAddr.toLowerCase() === token1.toLowerCase() && tokenOutAddr.toLowerCase() === token0.toLowerCase());
    if (!isValidPairDirection) {
      return reply.status(400).send({ error: "bad_swap_pair" });
    }
    const swapMode = b.swap.swapMode ?? "exact_out";
    const publicClient = getPublicClient(b.chainId, env);

    if (swapMode === "exact_in") {
      const swapPrepared = await prepareExactInSwapForMint(publicClient, {
        chainId: b.chainId,
        fee: b.fee,
        token0,
        token1,
        tokenIn: tokenInAddr,
        tokenOut: tokenOutAddr,
        amountInRequested: b.swap.amountIn!,
        amount0Desired: b.amount0Desired,
        amount1Desired: b.amount1Desired,
        recipient,
        swapRouter02,
        quoterV2,
        slippageBps,
      });
      if (!swapPrepared.ok) {
        return reply.status(400).send({ error: swapPrepared.error, detail: swapPrepared.detail });
      }
      for (const c of swapPrepared.calls) {
        calls.push({
          chainId: c.chainId,
          to: c.to,
          data: c.data,
          value: c.value.toString(),
        });
      }
      let balanceInLog = 0n;
      try {
        balanceInLog = await publicClient.readContract({
          address: tokenInAddr,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [recipient],
        });
      } catch {
        /* log-only */
      }
      const tokenInIsToken0 = tokenInAddr.toLowerCase() === token0.toLowerCase();
      const mintLegTokenIn = tokenInIsToken0 ? b.amount0Desired : b.amount1Desired;
      const spendableIn = balanceInLog > mintLegTokenIn ? balanceInLog - mintLegTokenIn : 0n;
      app.log.info(
        {
          scope: "swap_prepare",
          chainId: b.chainId,
          fee: b.fee,
          swapMode,
          slippageBps,
          quoterQuotedAmountOut: swapPrepared.quoterQuotedAmountOut,
          quoterQuotedAmountIn: null,
          callsEmitted: swapPrepared.calls.map((c) => ({
            to: c.to,
            selector: c.data.slice(0, 10).toLowerCase(),
            value: c.value.toString(),
          })),
          tokenIn: tokenInAddr,
          tokenOut: tokenOutAddr,
          balanceIn: balanceInLog.toString(),
          mintLegTokenIn: mintLegTokenIn.toString(),
          spendableIn: spendableIn.toString(),
          amountIn: swapPrepared.amountIn.toString(),
          amountOutMin: swapPrepared.amountOutMin.toString(),
          recipient,
          router: swapRouter02,
        },
        "prepared pre-mint swap call",
      );
    } else {
      let balanceIn: bigint;
      try {
        balanceIn = await publicClient.readContract({
          address: tokenInAddr,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [recipient],
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply.status(400).send({ error: "swap_balance_read_failed", detail: msg });
      }

      const tokenInIsToken0 = tokenInAddr.toLowerCase() === token0.toLowerCase();
      const mintLegTokenIn = tokenInIsToken0 ? b.amount0Desired : b.amount1Desired;
      const spendableIn = balanceIn > mintLegTokenIn ? balanceIn - mintLegTokenIn : 0n;

      const amountOutQuote = b.swap.amountOutQuote!;
      if (amountOutQuote <= 0n) {
        return reply.status(400).send({ error: "bad_swap_amount" });
      }
      let amountInQuoted: bigint;
      try {
        const quoteResult = await publicClient.readContract({
          address: quoterV2,
          abi: quoterV2Abi,
          functionName: "quoteExactOutputSingle",
          args: [
            {
              tokenIn: tokenInAddr,
              tokenOut: tokenOutAddr,
              amount: amountOutQuote,
              fee: b.fee,
              sqrtPriceLimitX96: 0n,
            },
          ],
        });
        amountInQuoted = quoteResult[0];
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply.status(400).send({ error: "swap_quote_failed", detail: msg });
      }

      if (amountInQuoted <= 0n) {
        return reply.status(400).send({ error: "swap_quote_zero" });
      }
      if (amountInQuoted > spendableIn) {
        return reply.status(400).send({
          error: "swap_insufficient_spendable",
          detail:
            "Not enough tokenIn balance after reserving the mint amounts. Reduce a mint amount, add tokenIn, or top up the other token.",
        });
      }

      const amountIn = amountInQuoted;
      const amountOutMin = (amountOutQuote * BigInt(10_000 - slippageBps)) / 10_000n;
      if (amountOutMin <= 0n) {
        return reply.status(400).send({ error: "bad_swap_min_out" });
      }
      const quoterQuotedAmountIn = amountInQuoted.toString();

      const approveIn = encodeApproveCalldata(tokenInAddr, swapRouter02, amountIn);
      calls.push({
        chainId: b.chainId,
        to: approveIn.to,
        data: approveIn.data,
        value: approveIn.value.toString(),
      });
      const swapCall = encodeExactInputSingleCalldata(
        b.chainId,
        swapRouter02,
        tokenInAddr,
        tokenOutAddr,
        b.fee,
        recipient,
        amountIn,
        amountOutMin,
      );
      calls.push({
        chainId: swapCall.chainId,
        to: swapCall.to,
        data: swapCall.data,
        value: swapCall.value.toString(),
      });

      app.log.info(
        {
          scope: "swap_prepare",
          chainId: b.chainId,
          fee: b.fee,
          swapMode,
          slippageBps,
          quoterQuotedAmountOut: null,
          quoterQuotedAmountIn,
          callsEmitted: calls.map((c) => ({
            to: c.to,
            selector: c.data.slice(0, 10).toLowerCase(),
            value: c.value,
          })),
          tokenIn: tokenInAddr,
          tokenOut: tokenOutAddr,
          balanceIn: balanceIn.toString(),
          mintLegTokenIn: mintLegTokenIn.toString(),
          spendableIn: spendableIn.toString(),
          amountIn: amountIn.toString(),
          amountOutMin: amountOutMin.toString(),
          recipient,
          router: swapRouter02,
        },
        "prepared pre-mint swap call",
      );
    }
  }

  if (b.mint !== false) {
    const approve0 = encodeApproveCalldata(token0, nonfungiblePositionManager, b.amount0Desired);
    const approve1 = encodeApproveCalldata(token1, nonfungiblePositionManager, b.amount1Desired);
    calls.push({ chainId: b.chainId, to: approve0.to, data: approve0.data, value: approve0.value.toString() });
    calls.push({ chainId: b.chainId, to: approve1.to, data: approve1.data, value: approve1.value.toString() });

    const mintCall = encodeMintCalldata(
      b.chainId,
      token0,
      token1,
      b.fee,
      b.tickLower,
      b.tickUpper,
      b.amount0Desired,
      b.amount1Desired,
      amount0Min,
      amount1Min,
      recipient,
    );
    calls.push({
      chainId: mintCall.chainId,
      to: mintCall.to,
      data: mintCall.data,
      value: mintCall.value.toString(),
    });
  }

  return { mode: w.mode, calls, chainId: b.chainId };
});

/** PK-mode executor for create+mint (client passes prepared calls). */
app.post("/positions/mint/execute", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      calls: z.array(
        z.object({
          chainId: z.number().int(),
          to: z.string(),
          data: z.string(),
          value: z.string(),
        }),
      ),
    })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });

  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w || w.mode !== "pk" || !w.encPayload) {
    return reply.status(400).send({ error: "pk_wallet_required" });
  }

  const firstCall = body.data.calls[0];
  if (!firstCall) return reply.status(400).send({ error: "empty_calls" });

  if (!isAddress(w.executorAddress)) return reply.status(400).send({ error: "wallet_mismatch" });

  let pkHex: `0x${string}`;
  try {
    pkHex = decryptPrivateKey(w.encPayload, env.PK_ENCRYPTION_KEY) as `0x${string}`;
  } catch {
    return reply.status(500).send({ error: "decrypt_failed" });
  }
  let derived;
  try {
    derived = privateKeyToAccount(pkHex);
  } catch {
    return reply.status(500).send({ error: "invalid_stored_key" });
  }
  if (derived.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
    return reply.status(500).send({ error: "wallet_mismatch" });
  }

  const chain = getChain(firstCall.chainId);
  if (!chain) return reply.status(400).send({ error: "unsupported_chain" });

  let lastCall: { to: string; data: string; value: string; chainId: number } | null = null;
  try {
    const walletClient = getWalletClient(firstCall.chainId, env, pkHex);
    const publicClient = getPublicClient(firstCall.chainId, env);
    const txHashes: string[] = [];
    const calls = body.data.calls;
    let nextNonce = await publicClient.getTransactionCount({
      address: derived.address,
      blockTag: "latest",
    });
    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i]!;
      lastCall = call;
      const value = BigInt(call.value);
      const fees = await publicClient.estimateFeesPerGas();

      const selector = call.data.slice(0, 10).toLowerCase();
      const tokenIdHex = call.data.length >= 74 ? call.data.slice(10, 74) : "";
      let tokenIdFromCall: bigint | null = null;
      if (/^[0-9a-fA-F]{64}$/.test(tokenIdHex)) {
        try {
          tokenIdFromCall = BigInt(`0x${tokenIdHex}`);
        } catch {
          tokenIdFromCall = null;
        }
      }
      const isDecrease = selector === "0x0c49ccbe";
      const isCollect = selector === "0xfc6f7865";
      const isBurn = selector === "0x42966c68";
      if ((isDecrease || isCollect || isBurn) && tokenIdFromCall !== null) {
        try {
          const pos = (await publicClient.readContract({
            address: call.to as `0x${string}`,
            abi: npmAbi,
            functionName: "positions",
            args: [tokenIdFromCall],
          })) as readonly unknown[];
          const liquidity = typeof pos[7] === "bigint" ? pos[7] : 0n;
          const tokensOwed0 = typeof pos[10] === "bigint" ? pos[10] : 0n;
          const tokensOwed1 = typeof pos[11] === "bigint" ? pos[11] : 0n;
          app.log.info(
            {
              scope: "execute_npm_position_pre",
              index: i,
              selector,
              tokenId: tokenIdFromCall.toString(),
              liquidity: liquidity.toString(),
              tokensOwed0: tokensOwed0.toString(),
              tokensOwed1: tokensOwed1.toString(),
              nonce: nextNonce.toString(),
            },
            "NPM position snapshot before rebalance step estimate",
          );
        } catch {}
      }
      app.log.info(
        {
          scope: "execute_call_pre",
          index: i,
          to: call.to,
          selector,
          value: call.value,
          nonce: nextNonce,
          chainId: call.chainId,
        },
        "about to estimate gas",
      );

      try {
        const isSwap = selector === "0x414bf389";
        const isApprove = selector === "0x095ea7b3";
        const tokenInFromCalldata = isSwap
          ? (`0x${call.data.slice(34, 74)}` as `0x${string}`)
          : null;
        const approveSpenderFromCalldata = isApprove
          ? (`0x${call.data.slice(34, 74)}` as `0x${string}`)
          : null;
        const approveAmountFromCalldata = isApprove
          ? BigInt(`0x${call.data.slice(74, 138)}`)
          : null;
        const nativeBalance = await publicClient.getBalance({ address: derived.address });
        let tokenInBalance: string | null = null;
        let tokenInAllowance: string | null = null;
        if (isSwap && tokenInFromCalldata) {
          try {
            const bal = (await publicClient.readContract({
              address: tokenInFromCalldata,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [derived.address],
            })) as bigint;
            tokenInBalance = bal.toString();
          } catch (e) {
            tokenInBalance = `read_failed:${e instanceof Error ? e.message : String(e)}`;
          }
          try {
            const allow = (await publicClient.readContract({
              address: tokenInFromCalldata,
              abi: erc20Abi,
              functionName: "allowance",
              args: [derived.address, call.to as `0x${string}`],
            })) as bigint;
            tokenInAllowance = allow.toString();
          } catch (e) {
            tokenInAllowance = `read_failed:${e instanceof Error ? e.message : String(e)}`;
          }
        }
        app.log.info(
          {
            scope: "execute_call_chain_state",
            index: i,
            totalCalls: calls.length,
            to: call.to,
            selector,
            value: call.value,
            nonce: nextNonce,
            chainId: call.chainId,
            executor: derived.address,
            isSwap,
            isApprove,
            tokenInFromCalldata,
            approveSpenderFromCalldata,
            approveAmountFromCalldata: approveAmountFromCalldata?.toString() ?? null,
            nativeBalance: nativeBalance.toString(),
            tokenInBalance,
            tokenInAllowance,
            allCallsSummary: calls.map((c, idx) => ({
              idx,
              to: c.to,
              selector: c.data.slice(0, 10).toLowerCase(),
              value: c.value,
            })),
          },
          "on-chain state immediately before estimateGas",
        );
      } catch (logErr) {
        app.log.warn(
          { scope: "execute_call_chain_state_failed", err: logErr instanceof Error ? logErr.message : String(logErr) },
          "failed to read chain state for diagnostics",
        );
      }

      let gas: bigint;
      try {
        gas = await publicClient.estimateGas({
          account: derived.address,
          to: call.to as `0x${string}`,
          data: call.data as `0x${string}`,
          value,
          nonce: nextNonce,
        });
      } catch (estimateErr) {
        const baseMsg = estimateErr instanceof Error ? estimateErr.message : String(estimateErr);
        let revertReason: string | null = null;
        try {
          await publicClient.call({
            account: derived.address,
            to: call.to as `0x${string}`,
            data: call.data as `0x${string}`,
            value,
          });
        } catch (callErr) {
          revertReason = callErr instanceof Error ? callErr.message : String(callErr);
        }
        app.log.error(
          {
            scope: "execute_call_estimate_revert",
            index: i,
            to: call.to,
            selector,
            value: call.value,
            chainId: call.chainId,
            revertReason,
            baseMsg,
          },
          "estimateGas reverted; eth_call revert reason captured",
        );
        throw estimateErr;
      }
      const gasBuffered = gas + (gas * EXECUTE_GAS_BUFFER_BPS) / 10_000n + EXECUTE_GAS_BUFFER_FLOOR;

      const hash = await sendPkTxWithExplicitNonce(walletClient, derived, chain, {
        to: call.to as `0x${string}`,
        data: call.data as `0x${string}`,
        value,
        nonce: nextNonce,
        gas: gasBuffered,
        maxFeePerGas: fees.maxFeePerGas ?? 0n,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n,
      });
      txHashes.push(hash);
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: 2_000,
        timeout: 600_000,
      });
      if ((isDecrease || isCollect || isBurn) && tokenIdFromCall !== null) {
        try {
          const posAfter = (await publicClient.readContract({
            address: call.to as `0x${string}`,
            abi: npmAbi,
            functionName: "positions",
            args: [tokenIdFromCall],
          })) as readonly unknown[];
          const liquidityAfter = typeof posAfter[7] === "bigint" ? posAfter[7] : 0n;
          const tokensOwed0After = typeof posAfter[10] === "bigint" ? posAfter[10] : 0n;
          const tokensOwed1After = typeof posAfter[11] === "bigint" ? posAfter[11] : 0n;
          app.log.info(
            {
              scope: "execute_npm_position_post",
              index: i,
              selector,
              tokenId: tokenIdFromCall.toString(),
              txHash: hash,
              receiptStatus: receipt.status,
              liquidity: liquidityAfter.toString(),
              tokensOwed0: tokensOwed0After.toString(),
              tokensOwed1: tokensOwed1After.toString(),
            },
            "NPM position snapshot after rebalance step receipt",
          );
        } catch {}
      }
      if (receipt.status !== "success") {
        throw new Error(`chain_tx_reverted:${hash}`);
      }
      nextNonce += 1;
    }
    return { txHashes, chainId: firstCall.chainId };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    app.log.error(
      {
        scope: "execute_failed",
        errorMessage: msg,
        lastCall,
      },
      "/positions/mint/execute failed",
    );
    return reply.status(502).send({ error: "tx_send_failed", detail: msg });
  }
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
  const result = await runWorkerTick(db, env);
  return result;
});

const pollMs = Number(process.env.WORKER_POLL_MS ?? "0");
if (pollMs > 0) {
  setInterval(() => {
    void runWorkerTick(db, env).catch((e) => app.log.error(e));
  }, pollMs);
}

const port = env.PORT;
await app.listen({ port, host: "0.0.0.0" });
app.log.info(`ARUS API listening on ${port}`);
