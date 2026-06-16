import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import dotenv from "dotenv";
import Fastify from "fastify";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load env from Render Secret File locations + local dev paths. dotenv does NOT override
// already-set process.env, so dashboard env vars (when present) still take precedence.
const envCandidates = [
  path.join(process.cwd(), ".env"), // service working directory (Render also mirrors secret file here)
  path.join(__dirname, "../../../.env"), // repo root relative to dist/server.js (local dev)
  path.join(__dirname, "../../../.env.local"),
];
// Render Secret Files mount at /etc/secrets/<filename> with an arbitrary name (e.g. "arus-api.env").
// Load every *.env there so the file works regardless of its exact name.
try {
  const secretsDir = "/etc/secrets";
  if (fs.existsSync(secretsDir)) {
    for (const f of fs.readdirSync(secretsDir)) {
      if (f.endsWith(".env")) envCandidates.unshift(path.join(secretsDir, f));
    }
  }
} catch {
  // ignore: /etc/secrets not present (e.g. local dev)
}
for (const candidate of envCandidates) {
  dotenv.config({ path: candidate });
}

import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { decodeFunctionData, isAddress, type Chain, type Hex, type WalletClient } from "viem";
import { z } from "zod";
import {
  jobs,
  positions,
  profiles,
  users,
  walletNativeBalances,
  wallets,
} from "./db/schema.js";
import { registerAdminRoutes } from "./admin/registerAdminRoutes.js";
import { registerBillingRoutes } from "./billing/registerBillingRoutes.js";
import { getUsdCreditBalance } from "./billing/balance.js";
import { refreshBillingCreditPaused } from "./billing/creditPause.js";
import {
  applyManualActionFee,
  enforceRebalanceSolvency,
  InsufficientCreditForRebalanceError,
  type ManualFeeOperation,
} from "./billing/platformFee.js";
import {
  getUserSubscriptionState,
  subscriptionApiPayload,
} from "./billing/subscription.js";
import {
  assertAutoRebalanceSlotAvailable,
  AutoRebalanceSlotLimitError,
  countEnabledAutoRebalancePositions,
} from "./billing/subscriptionSlots.js";
import { serializeUsdRational } from "@arus/domain";
import { createDb } from "./db/client.js";
import { syncUserFromTelegramAuth } from "./db/syncUserFromTelegram.js";
import { ensureBannedAtColumn } from "./db/ensureBannedAt.js";
import { ensureTelegramUsernameColumn } from "./db/ensureTelegramUsername.js";
import { ensureAdminTelegramChatIdColumn } from "./db/ensureAdminTelegramChatId.js";
import { ensureBillingCreditPausedColumn } from "./db/ensureBillingCreditPaused.js";
import { ensureSubscriptionColumns } from "./db/ensureSubscriptionColumns.js";
import { ensurePositionDelegationsTable } from "./db/ensurePositionDelegations.js";
import { ensureNativeUsdRatesTable } from "./db/ensureNativeUsdRates.js";
import { registerAdminTelegramWebhookRoutes } from "./routes/adminTelegramWebhook.js";
import { registerTelegramWebhookRoutes } from "./routes/telegramWebhook.js";
import { notifyAdminsNewUser } from "./lib/adminTelegramNotify.js";
import { loadEnv } from "./lib/env.js";
import { PROD_CORS_ORIGINS } from "./lib/prodOrigins.js";
import { signSession } from "./lib/jwt.js";
import { decryptPrivateKey, encryptPrivateKey } from "./lib/pkCrypto.js";
import { type TokenSymbol } from "@arus/contracts";
import { registerRegistryRoutes } from "./routes/registryRoutes.js";
import {
  getFeesForPairSymbols,
  getPoolAddress,
  getTokenBySymbol,
  getUniswapV3Addresses,
  hydrateRegistryContracts,
  isSupportedChainId,
  isTokenSymbol,
  loadRegistry,
} from "./services/registry.js";
import { AUTO_REBALANCE_FALLBACK_BUFFER_TICKS } from "@arus/domain";
import {
  computePositionPerformance,
  mergeAutomationOnPatch,
  stampSegmentCloseFromAutomation,
} from "./services/positionPerformanceService.js";
import { getChain, getPublicClient, getWalletClient } from "./lib/rpc.js";
import { parseInitDataUser, validateTelegramInitData } from "./lib/telegram.js";
import { makeAuthMiddleware, makeRequireAdmin } from "./middleware/auth.js";
import {
  encodeApproveCalldata,
  encodeBurnCalldata,
  encodeCollectCalldata,
  encodeDecreaseLiquidityCalldata,
  encodeExactInputSingleCalldata,
  encodeMintCalldata,
} from "./services/uniswap/calldata.js";
import { discoverNpmTokenIds } from "./services/uniswap/discover.js";
import { importFreshMintPosition } from "./services/uniswap/importFreshMint.js";
import { extractMintedNpmTokenId } from "./services/uniswap/mintFromReceipt.js";
import {
  collectKnownChainNftTokenIds,
  filterDiscoverCloseCandidates,
  findOrphanRebalanceRowForMint,
} from "./services/uniswap/discoverRebalance.js";
import {
  applyPositionNftRelink,
  handleNftTrackingDrift,
  loadExecutorOwnedNftTokenIds,
  reconcilePositionNftTracking,
} from "./services/rebalance/positionNftTracking.js";
import { notifyNftTrackingDrift } from "./lib/telegramNotify.js";
import { applyRebalanceMintTokenIdUpdate } from "./services/uniswap/postRebalanceMint.js";
import { getInFlightRebalancePositionIds } from "./services/rebalance/rebalanceInFlight.js";
import { markRebalanceInFlight } from "./services/rebalance/rebalanceInFlight.js";
import {
  buildPositionRecoveryMeta,
  isDiscoverProtectedOrphan,
  isPositionLifecycleTerminated,
  isRecoveryAbandoned,
  markAutomationAfterManualClose,
  syncSnapshotFromAutomation,
  shouldIncludePositionInList,
  shouldIncludePositionInLiveList,
  stampZeroLiquiditySyncSnapshot,
  automationAfterDiscoverSurfaceOwnedFundedNft,
  shouldDiscoverReopenClosedRow,
  shouldDiscoverReopenClosedRowWithOnchainLiquidity,
  shouldDiscoverSurfaceOwnedFundedNftRow,
  onchainValueFromSnapshot,
  snapshotHasFundedOnchainValue,
  onchainPositionHasFundedValue,
  positionRowHasListableOnChainValue,
} from "./services/rebalance/rebalanceRecovery.js";
import {
  hasPendingReinvestJob,
  isReinvestInFlightAutomation,
} from "./services/rebalance/reinvestInFlight.js";
import { parseAutoRebalanceSettings } from "./services/uniswap/autoRebalance.js";
import { registerRebalanceRoutes, enrichPositionsWithRebalanceInFlight } from "./routes/rebalanceRoutes.js";
import { readPositionSnapshot, type PositionOnchainSnapshot } from "./services/uniswap/readPosition.js";
import {
  buildNextCloseExitCall,
  buildPositionCloseCalls,
  isPositionClearedForBurn,
} from "./services/uniswap/closePositionCalls.js";
import { syncPositionFromChain } from "./services/uniswap/syncPosition.js";
import {
  buildRebalanceTxCalls,
  type RebalanceEncodedCall,
} from "./services/uniswap/rebalanceCalls.js";
import { validateMintExecuteCalls } from "./services/uniswap/validateMintExecuteCalls.js";
import { planPreMintSwapForBalances } from "./services/uniswap/preMintSwapPlan.js";
import { prepareExactInSwapForMint } from "./services/uniswap/swapPrepare.js";
import { userCanAutoRebalance, userHasActivePkWallet } from "./lib/autoRebalancePolicy.js";
import { assertWcAutoRebalanceAllowed } from "./lib/wcAutoRebalanceGuard.js";
import { getWcAutoRebalanceChainIds } from "./lib/wcAutoRebalancePolicy.js";
import {
  confirmPositionDelegation,
  revokePositionDelegation,
} from "./services/delegation/delegationService.js";
import { prepareDelegationGrants } from "./services/delegation/prepareDelegation.js";
import { runWorkerTick } from "./worker/runTick.js";
import { insertClientDebugLog } from "./services/clientDebugLog.js";
import { runMigrations } from "./migrate.js";
import { runRegistrySeed } from "./db/seed/registry.js";
import { networks } from "./db/schema.js";
import { erc20Abi, factoryAbi, npmAbi, poolAbi, quoterV2Abi } from "./services/uniswap/abis.js";

const env = loadEnv();
if (process.env.RUN_MIGRATIONS === "1") {
  await runMigrations(env.DATABASE_URL);
}
await ensureBannedAtColumn(env.DATABASE_URL);
await ensureTelegramUsernameColumn(env.DATABASE_URL);
await ensureBillingCreditPausedColumn(env.DATABASE_URL);
await ensureAdminTelegramChatIdColumn(env.DATABASE_URL);
await ensureSubscriptionColumns(env.DATABASE_URL);
await ensurePositionDelegationsTable(env.DATABASE_URL);
await ensureNativeUsdRatesTable(env.DATABASE_URL);
const db = createDb(env);
const existingNetworks = await db.select({ chainId: networks.chainId }).from(networks);
if (existingNetworks.length === 0) {
  console.warn("[registry] empty — seeding (or run: npm run db:seed -w @arus/api)");
  try {
    await runRegistrySeed(env.DATABASE_URL);
  } catch (e) {
    console.warn("[registry] auto-seed failed:", e instanceof Error ? e.message : e);
  }
}
await loadRegistry(db, true);
await hydrateRegistryContracts(db);
const requireUser = makeAuthMiddleware(env, db);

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

const EXECUTE_GAS_BUFFER_BPS = 2_500n; // +25%
const EXECUTE_GAS_BUFFER_FLOOR = 25_000n;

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

function parseCorsOrigins(raw: string): string | boolean | RegExp | (string | RegExp)[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    return env.NODE_ENV === "production" ? [...PROD_CORS_ORIGINS] : false;
  }
  if (parts.length === 1) return parts[0]!;
  return parts;
}

await app.register(cookie);
await app.register(cors, {
  origin: parseCorsOrigins(env.CORS_ORIGIN),
  credentials: true,
});

registerBillingRoutes(app, { db, env, requireUser });
registerRebalanceRoutes(app, { db, env, requireUser });
registerRegistryRoutes(app, db);

const isProd = env.NODE_ENV === "production";
const cookieOpts = {
  path: "/",
  httpOnly: true,
  sameSite: (isProd ? "none" : "lax") as "none" | "lax",
  secure: isProd,
  maxAge: 60 * 60 * 24 * 7,
};

const requireAdmin = makeRequireAdmin(env, db);
registerAdminRoutes(app, { db, env, requireUser, requireAdmin, cookieOpts });
registerTelegramWebhookRoutes(app, { db, env });
registerAdminTelegramWebhookRoutes(app, { db, env });

app.get("/health", async () => ({ ok: true, service: "arus-api" }));

app.post("/auth/telegram", async (req, reply) => {
  const body = z.object({ initData: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (
    !validateTelegramInitData(body.data.initData, env.TELEGRAM_BOT_TOKEN, {
      maxAgeSeconds: env.TELEGRAM_INITDATA_MAX_AGE_SEC,
    })
  ) {
    return reply.status(401).send({ error: "invalid_init_data" });
  }
  const tg = parseInitDataUser(body.data.initData);
  if (!tg?.id) return reply.status(400).send({ error: "no_user" });

  let sync: Awaited<ReturnType<typeof syncUserFromTelegramAuth>>;
  try {
    sync = await syncUserFromTelegramAuth(db, tg);
  } catch {
    return reply.status(500).send({ error: "create_user" });
  }
  if (!sync.ok) {
    return reply.status(403).send({ error: "access_restricted" });
  }
  const { userId, isNew } = sync;
  await db.insert(profiles).values({ userId }).onConflictDoNothing();

  if (isNew) {
    void db
      .select({
        telegramId: users.telegramId,
        telegramUsername: users.telegramUsername,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .then(([u]) => {
        if (!u) return;
        return notifyAdminsNewUser(env, db, {
          userId,
          telegramId: Number(u.telegramId),
          telegramUsername: u.telegramUsername,
          createdAt: u.createdAt,
        });
      })
      .catch((e) => req.log.warn({ err: e, userId }, "admin_notify_new_user_failed"));
  }

  const token = await signSession(env, userId);
  reply.setCookie("session", token, cookieOpts);
  return { ok: true, userId, accessToken: token };
});

app.get("/me", { preHandler: requireUser }, async (req) => {
  const [p] = await db
    .select({
      userId: profiles.userId,
      uiDefaultChainId: profiles.uiDefaultChainId,
      locale: profiles.locale,
      utilizationPercent: profiles.utilizationPercent,
    })
    .from(profiles)
    .where(eq(profiles.userId, req.userId!))
    .limit(1);
  const w = await getActiveWalletForUser(req.userId!);
  const pauseRefresh = await refreshBillingCreditPaused(db, req.userId!);
  const usdCreditBalance = await getUsdCreditBalance(db, req.userId!);
  const effectiveSub = await getUserSubscriptionState(db, req.userId!);
  const slotsUsed = await countEnabledAutoRebalancePositions(db, req.userId!);
  const subscription = subscriptionApiPayload(effectiveSub, { slotsUsed });
  return {
    profile: p ?? null,
    wallet: w
      ? { mode: w.mode, executorAddress: w.executorAddress }
      : null,
    billing: { usdCreditBalance, creditPaused: pauseRefresh.paused },
    subscription,
    features: { wcAutoRebalanceChainIds: getWcAutoRebalanceChainIds(env) },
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
    !isSupportedChainId(body.data.uiDefaultChainId)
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
    isSupportedChainId(chainId) &&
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
  if (!isSupportedChainId(query.data.chainId)) {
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
  if (!isSupportedChainId(body.data.chainId)) {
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
  if (!isSupportedChainId(chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isTokenSymbol(tokenA) || !isTokenSymbol(tokenB)) {
    return reply.status(400).send({ error: "bad_token_symbol" });
  }
  if (tokenA === tokenB) return reply.status(400).send({ error: "same_token" });

  const infoA = getTokenBySymbol(chainId, tokenA);
  const infoB = getTokenBySymbol(chainId, tokenB);
  if (!infoA || !infoB) return reply.status(400).send({ error: "token_not_on_chain" });

  await loadRegistry(db);
  const fees = getFeesForPairSymbols(chainId, tokenA, tokenB);
  if (fees.length === 0) return reply.status(404).send({ error: "pool_not_found" });
  return { chainId, tokenA, tokenB, fees };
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
  if (!isSupportedChainId(chainId)) {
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
  const client = getPublicClient(chainId, env);

  await loadRegistry(db);
  let pool = getPoolAddress(chainId, tokenA, tokenB, fee);
  if (!pool) {
    const { factory } = getUniswapV3Addresses(chainId);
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
  if (!isSupportedChainId(chainId)) {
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
      ? and(eq(positions.userId, req.userId!), eq(positions.chainId, query.data.chainId))
      : eq(positions.userId, req.userId!);

  const allRows = await db
    .select()
    .from(positions)
    .where(whereExpr)
    .orderBy(desc(positions.createdAt));

  const ownedTokenIds =
    query.data.chainId !== undefined
      ? await loadExecutorOwnedNftTokenIds(db, env, {
          userId: req.userId!,
          chainId: query.data.chainId,
        })
      : null;
  const ownedNftSet =
    ownedTokenIds !== null ? new Set(ownedTokenIds.map((t) => t.toString())) : null;

  const list = allRows.filter((p) =>
    shouldIncludePositionInLiveList(p.automation, p.status, p.nftTokenId, ownedNftSet),
  );

  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
    body: JSON.stringify({
      sessionId: "1fb403",
      runId: "chain-first",
      hypothesisId: "H,I",
      location: "server.ts:GET /positions",
      message: "positions list query",
      data: {
        chainId: query.data.chainId ?? null,
        ownedNftCount: ownedNftSet?.size ?? null,
        ownedNftIds: ownedNftSet ? [...ownedNftSet] : null,
        allCount: allRows.length,
        includedCount: list.length,
        included: list.map((p) => ({
          id: p.id,
          status: p.status,
          nftTokenId: p.nftTokenId,
        })),
        excludedNotOwned: allRows
          .filter(
            (p) =>
              shouldIncludePositionInList(p.automation, p.status) &&
              !shouldIncludePositionInLiveList(
                p.automation,
                p.status,
                p.nftTokenId,
                ownedNftSet,
              ),
          )
          .map((p) => ({
            id: p.id,
            status: p.status,
            nftTokenId: p.nftTokenId,
          })),
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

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

  const rebalanceInFlightById = await enrichPositionsWithRebalanceInFlight(
    db,
    req.userId!,
    positionIds,
  );

  return {
    positions: list.map((p) => ({
      ...p,
      lastSyncJob: lastSyncJobByPositionId[p.id] ?? null,
      performance: computePositionPerformance(p.automation, p.chainId),
      rebalanceInFlight: rebalanceInFlightById[p.id] ?? false,
      ...buildPositionRecoveryMeta({
        automation: p.automation,
        status: p.status,
        rebalanceInFlight: rebalanceInFlightById[p.id] ?? false,
      }),
    })),
  };
});

app.post("/positions/discover", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      chainId: z.number(),
      address: z.string(),
      lastMintTxHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(),
      fastMintImport: z.boolean().optional(),
      mintAutomationDefaults: z
        .object({
          bufferTicks: z.number().int().nonnegative().optional(),
        })
        .optional(),
    })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  if (!isAddress(body.data.address)) return reply.status(400).send({ error: "bad_address" });
  if (!isSupportedChainId(body.data.chainId)) {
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

  if (body.data.fastMintImport && body.data.lastMintTxHash) {
    try {
      const fast = await importFreshMintPosition({
        db,
        client,
        userId: req.userId!,
        chainId: body.data.chainId,
        executorAddress: addr,
        lastMintTxHash: body.data.lastMintTxHash as Hex,
        mintAutomationDefaults: body.data.mintAutomationDefaults,
      });
      const balance = await client.getBalance({ address: addr });
      return {
        address: body.data.address,
        nativeWei: balance.toString(),
        positionsFound: fast.mintedNftTokenId ? 1 : 0,
        positionsInserted: fast.positionsInserted,
        positionsReopened: fast.positionsReopened,
        positionsReassigned: 0,
        positionsReconciled: 0,
        nftTokenIds: fast.mintedNftTokenId ? [fast.mintedNftTokenId] : [],
        mintedNftTokenId: fast.mintedNftTokenId,
        importedPositionId: fast.importedPositionId,
        fastMintImport: true,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return reply.status(502).send({ error: "fast_mint_import_failed", detail: msg });
    }
  }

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
  let reopened = 0;
  let reassigned = 0;
  let reconciled = 0;
  let importedPositionId: string | null = null;
  const discoverTrace: Array<{
    nftTokenId: string;
    dbStatus: string | null;
    onchainLiquidity: string;
    onchainOwed0: string;
    onchainOwed1: string;
    action: string;
    reason?: string;
  }> = [];
  const ownedTokenIds = new Set(tokenIds.map((t) => t.toString()));
  const existingRows = await db
    .select({
      id: positions.id,
      nftTokenId: positions.nftTokenId,
      status: positions.status,
      automation: positions.automation,
      createdAt: positions.createdAt,
    })
    .from(positions)
    .where(and(eq(positions.userId, req.userId!), eq(positions.chainId, body.data.chainId)));
  const knownChainNftIds = collectKnownChainNftTokenIds(existingRows);
  const inFlightIds = await getInFlightRebalancePositionIds(db, {
    userId: req.userId!,
    chainId: body.data.chainId,
    positionIds: existingRows.map((r) => r.id),
  });
  for (const row of existingRows) {
    const [pFull] = await db
      .select()
      .from(positions)
      .where(eq(positions.id, row.id))
      .limit(1);
    if (!pFull) continue;
    const tracking = await reconcilePositionNftTracking(db, env, {
      position: pFull,
      ownedTokenIds: tokenIds,
      existingRows,
      inFlight: inFlightIds.has(row.id),
    });
    if (tracking.outcome === "relinked") {
      row.nftTokenId = tracking.newNftTokenId;
      reconciled += 1;
      continue;
    }
    if (tracking.outcome === "drift") {
      const automationRecord =
        pFull.automation && typeof pFull.automation === "object"
          ? (pFull.automation as Record<string, unknown>)
          : {};
      const nextAutomation = await handleNftTrackingDrift(db, {
        positionId: pFull.id,
        automation: automationRecord,
        reason: tracking.reason,
      });
      await db
        .update(positions)
        .set({ automation: nextAutomation })
        .where(eq(positions.id, pFull.id));
      await notifyNftTrackingDrift(env, db, {
        userId: pFull.userId,
        positionId: pFull.id,
        label: pFull.label,
        chainId: pFull.chainId,
        trackedNftTokenId: pFull.nftTokenId,
        reason: tracking.reason,
        automation: nextAutomation,
      });
    }
  }
  const positionIdsToClose = filterDiscoverCloseCandidates(
    existingRows,
    ownedTokenIds,
    inFlightIds,
  );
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
  for (const row of existingRows) {
    if (ownedTokenIds.has(row.nftTokenId)) continue;
    if (isDiscoverProtectedOrphan(row, ownedTokenIds)) continue;
    if (isPositionLifecycleTerminated(row.status, row.automation)) continue;
    const prev =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : {};
    const automation = stampZeroLiquiditySyncSnapshot(
      prev,
      syncSnapshotFromAutomation(row.automation),
    );
    await db
      .update(positions)
      .set({ status: "closed", automation })
      .where(eq(positions.id, row.id));
  }
  for (const tid of tokenIds) {
    const nftTokenId = tid.toString();
    const isFreshMint = mintedTokenIdStr !== null && nftTokenId === mintedTokenIdStr;
    let snapshot: PositionOnchainSnapshot | null = null;
    try {
      snapshot = await readPositionSnapshot(client, body.data.chainId, tid);
    } catch {
      snapshot = null;
    }
    const onchain = snapshot ? onchainValueFromSnapshot(snapshot) : { liquidity: 0n, owed0: 0n, owed1: 0n };
    const existing = await db
      .select({ id: positions.id, status: positions.status, automation: positions.automation })
      .from(positions)
      .where(
        and(
          eq(positions.userId, req.userId!),
          eq(positions.chainId, body.data.chainId),
          eq(positions.nftTokenId, nftTokenId),
        ),
      )
      .limit(1);
    const row = existing[0];
    if (row) {
      const st = row.status.trim().toLowerCase();
      const shouldSurface = shouldDiscoverSurfaceOwnedFundedNftRow(
        st,
        row.automation,
        onchain,
      );
      const needsFundedSync =
        onchainPositionHasFundedValue(onchain) &&
        !positionRowHasListableOnChainValue(row.automation);
      if (shouldSurface) {
        const automation =
          row.automation && typeof row.automation === "object"
            ? automationAfterDiscoverSurfaceOwnedFundedNft(
                row.automation as Record<string, unknown>,
              )
            : {};
        await db
          .update(positions)
          .set({ status: "active", automation })
          .where(eq(positions.id, row.id));
      }
      if (shouldSurface || needsFundedSync) {
        const [surfacedRow] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, row.id))
          .limit(1);
        if (surfacedRow) {
          try {
            await syncPositionFromChain(db, env, surfacedRow, { skipExternalFeeCheck: true });
          } catch {
            /* best-effort resync after surfacing */
          }
        }
        if (shouldSurface) {
          reopened += 1;
          discoverTrace.push({
            nftTokenId,
            dbStatus: st,
            onchainLiquidity: onchain.liquidity.toString(),
            onchainOwed0: onchain.owed0.toString(),
            onchainOwed1: onchain.owed1.toString(),
            action: "surfaced",
          });
        } else {
          discoverTrace.push({
            nftTokenId,
            dbStatus: st,
            onchainLiquidity: onchain.liquidity.toString(),
            onchainOwed0: onchain.owed0.toString(),
            onchainOwed1: onchain.owed1.toString(),
            action: "synced",
            reason: "funded_onchain_stale_snapshot",
          });
        }
        if (isFreshMint) importedPositionId = row.id;
      } else {
        discoverTrace.push({
          nftTokenId,
          dbStatus: st,
          onchainLiquidity: onchain.liquidity.toString(),
          onchainOwed0: onchain.owed0.toString(),
          onchainOwed1: onchain.owed1.toString(),
          action: "unchanged",
          reason: "existing_row_no_surface",
        });
      }
      if (isFreshMint && importedPositionId === null && st !== "archived" && st !== "closed" && st !== "inactive") {
        importedPositionId = row.id;
      }
      continue;
    }

    const orphanMatch = await findOrphanRebalanceRowForMint(db, env, {
      chainId: body.data.chainId,
      newNftTokenId: tid,
      inFlightIds,
      existingRows,
    });
    if (orphanMatch) {
      try {
        await applyPositionNftRelink(db, env, {
          positionId: orphanMatch.positionId,
          oldNftTokenId: orphanMatch.oldNftTokenId,
          newNftTokenId: nftTokenId,
        });
      } catch {
        /* best-effort relink after orphan match */
      }
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "01b8b0" },
        body: JSON.stringify({
          sessionId: "01b8b0",
          runId: "pre-fix",
          hypothesisId: "C,E",
          location: "server.ts:discover:orphanMatch",
          message: "orphan nft reassigned",
          data: {
            newNftTokenId: nftTokenId,
            positionId: orphanMatch.positionId,
            oldNftTokenId: orphanMatch.oldNftTokenId,
            onchainLiquidity: onchain.liquidity.toString(),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      reassigned += 1;
      discoverTrace.push({
        nftTokenId,
        dbStatus: null,
        onchainLiquidity: onchain.liquidity.toString(),
        onchainOwed0: onchain.owed0.toString(),
        onchainOwed1: onchain.owed1.toString(),
        action: "reassigned",
      });
      continue;
    }

    const hasVisibleRowForNft = existingRows.some(
      (r) =>
        r.nftTokenId === nftTokenId &&
        r.status.trim().toLowerCase() !== "archived",
    );
    if (knownChainNftIds.has(nftTokenId) && hasVisibleRowForNft) {
      if (!onchainPositionHasFundedValue(onchain)) {
        discoverTrace.push({
          nftTokenId,
          dbStatus: null,
          onchainLiquidity: onchain.liquidity.toString(),
          onchainOwed0: onchain.owed0.toString(),
          onchainOwed1: onchain.owed1.toString(),
          action: "skipped",
          reason: "known_chain_nft_visible_row",
        });
        continue;
      }
      discoverTrace.push({
        nftTokenId,
        dbStatus: null,
        onchainLiquidity: onchain.liquidity.toString(),
        onchainOwed0: onchain.owed0.toString(),
        onchainOwed1: onchain.owed1.toString(),
        action: "unchanged",
        reason: "funded_known_chain_row_handled_above",
      });
      continue;
    }

    const importStatus = onchainPositionHasFundedValue(onchain) ? "active" : "closed";

    let automation: Record<string, unknown> | undefined;
    if (isFreshMint && snapshot !== null && snapshot.poolTick !== null) {
      automation = {
        arusMintAutoDefaults: {
          ticksBelowPrice: Math.max(0, snapshot.poolTick - snapshot.tickLower),
          ticksAbovePrice: Math.max(0, snapshot.tickUpper - snapshot.poolTick),
          bufferTicks: AUTO_REBALANCE_FALLBACK_BUFFER_TICKS,
        },
      };
    }
    const [insertedRow] = await db
      .insert(positions)
      .values({
        userId: req.userId!,
        chainId: body.data.chainId,
        nftTokenId,
        label: "",
        status: importStatus,
        ...(automation ? { automation } : {}),
      })
      .returning({ id: positions.id });
    if (insertedRow) {
      const [importedRow] = await db
        .select()
        .from(positions)
        .where(eq(positions.id, insertedRow.id))
        .limit(1);
      if (importedRow) {
        try {
          await syncPositionFromChain(db, env, importedRow, { skipExternalFeeCheck: true });
        } catch {
          /* best-effort sync after import */
        }
      }
    }
    inserted += 1;
    discoverTrace.push({
      nftTokenId,
      dbStatus: importStatus,
      onchainLiquidity: onchain.liquidity.toString(),
      onchainOwed0: onchain.owed0.toString(),
      onchainOwed1: onchain.owed1.toString(),
      action: importStatus === "active" ? "inserted" : "inserted_closed",
    });
    if (isFreshMint && insertedRow) importedPositionId = insertedRow.id;
  }

  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
    body: JSON.stringify({
      sessionId: "1fb403",
      runId: "post-fix",
      hypothesisId: "F,G",
      location: "server.ts:POST /positions/discover",
      message: "discover completed",
      data: {
        chainId: body.data.chainId,
        executorAddress: body.data.address,
        positionsFound: tokenIds.length,
        nftTokenIds: tokenIds.map((t) => t.toString()),
        positionsInserted: inserted,
        positionsReopened: reopened,
        positionsReassigned: reassigned,
        positionsReconciled: reconciled,
        importedPositionId,
        discoverTrace,
      },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion

  return {
    address: body.data.address,
    nativeWei: balance.toString(),
    positionsFound: tokenIds.length,
    positionsInserted: inserted,
    positionsReopened: reopened,
    positionsReassigned: reassigned,
    positionsReconciled: reconciled,
    nftTokenIds: tokenIds.map((t) => t.toString()),
    mintedNftTokenId: mintedTokenIdStr,
    importedPositionId,
    discoverTrace,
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
  const inFlightMap = await enrichPositionsWithRebalanceInFlight(db, req.userId!, [p.id]);
  return {
    position: {
      ...p,
      performance: computePositionPerformance(p.automation, p.chainId),
      rebalanceInFlight: inFlightMap[p.id] ?? false,
    },
  };
});

app.get("/positions/:id/delegation/prepare", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!p) return reply.status(404).send({ error: "not_found" });
  const wcGuard = await assertWcAutoRebalanceAllowed(db, env, req.userId!, p.chainId);
  if (!wcGuard.ok) return reply.status(400).send({ error: wcGuard.error });
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, req.userId!), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  if (!w || w.mode !== "wc") return reply.status(400).send({ error: "wc_wallet_required" });
  const automation = p.automation && typeof p.automation === "object" ? (p.automation as Record<string, unknown>) : null;
  const sync =
    automation?.syncSnapshot && typeof automation.syncSnapshot === "object"
      ? (automation.syncSnapshot as Record<string, unknown>)
      : null;
  if (!sync) return reply.status(400).send({ error: "missing_sync_snapshot" });
  const prepared = prepareDelegationGrants({
    env,
    chainId: p.chainId,
    executorAddress: w.executorAddress as `0x${string}`,
    syncSnapshot: sync,
  });
  if ("error" in prepared) return reply.status(400).send({ error: prepared.error });
  return prepared;
});

app.post("/positions/:id/delegation/confirm", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const [pConf] = await db
    .select({ chainId: positions.chainId })
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!pConf) return reply.status(404).send({ error: "not_found" });
  const wcGuardConf = await assertWcAutoRebalanceAllowed(db, env, req.userId!, pConf.chainId);
  if (!wcGuardConf.ok) return reply.status(400).send({ error: wcGuardConf.error });
  const out = await confirmPositionDelegation(db, env, { userId: req.userId!, positionId: id });
  if ("error" in out) return reply.status(400).send({ error: out.error });
  return out;
});

app.delete("/positions/:id/delegation", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const out = await revokePositionDelegation(db, env, { userId: req.userId!, positionId: id });
  if ("error" in out) return reply.status(400).send({ error: out.error });
  return out;
});

app.patch("/positions/:id", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const autoRebalanceSchema = z
    .object({
      enabled: z.boolean().optional(),
      bufferTicks: z.number().int().min(0).optional(),
      bufferInsideEnabled: z.boolean().optional(),
      ticksBelowPrice: z.number().int().min(0).optional(),
      ticksAbovePrice: z.number().int().min(0).optional(),
      preMintSwapMode: z.enum(["heuristic", "exact"]).optional(),
      reinvest: z
        .object({
          enabled: z.boolean().optional(),
          thresholdPct: z.number().int().min(1).max(100).optional(),
        })
        .optional(),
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
  const [existing] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  if (!existing) return reply.status(404).send({ error: "not_found" });

  const upd: { label?: string; automation?: Record<string, unknown> } = {};
  if (body.data.label !== undefined) upd.label = body.data.label;
  if (body.data.automation !== undefined) {
    const prevAutomation =
      existing.automation && typeof existing.automation === "object"
        ? (existing.automation as Record<string, unknown>)
        : null;
    upd.automation = mergeAutomationOnPatch({
      existing: prevAutomation,
      incoming: body.data.automation,
      chainId: existing.chainId,
      nftTokenId: existing.nftTokenId,
    });
  }
  if (Object.keys(upd).length === 0) return { ok: true };
  if (upd.automation !== undefined) {
    const ar = upd.automation.autoRebalance;
    const prevAutomationObj =
      existing.automation && typeof existing.automation === "object"
        ? (existing.automation as Record<string, unknown>)
        : null;
    const prevAr =
      prevAutomationObj?.autoRebalance && typeof prevAutomationObj.autoRebalance === "object"
        ? (prevAutomationObj.autoRebalance as { enabled?: boolean })
        : null;
    const wasEnabled = prevAr?.enabled === true;
    if (ar && typeof ar === "object" && (ar as { enabled?: boolean }).enabled === true) {
      if (!wasEnabled) {
        try {
          await assertAutoRebalanceSlotAvailable(db, req.userId!, id);
        } catch (e) {
          if (e instanceof AutoRebalanceSlotLimitError) {
            return reply.status(403).send({
              error: e.code,
              limit: e.limit,
              current: e.current,
            });
          }
          throw e;
        }
      }
      const wcGuardPatch = await assertWcAutoRebalanceAllowed(db, env, req.userId!, existing.chainId);
      if (!wcGuardPatch.ok) return reply.status(400).send({ error: wcGuardPatch.error });
      if (!(await userCanAutoRebalance(db, env, req.userId!, id, existing.chainId))) {
        return reply.status(400).send({ error: "auto_rebalance_requires_delegation_or_pk" });
      }
      try {
        await enforceRebalanceSolvency(db, req.userId!);
      } catch (e) {
        if (e instanceof InsufficientCreditForRebalanceError) {
          return reply.status(402).send({ error: e.code });
        }
        throw e;
      }
    }
    const mergedAuto =
      upd.automation.autoRebalance && typeof upd.automation.autoRebalance === "object"
        ? (upd.automation.autoRebalance as Record<string, unknown>)
        : null;
    const reinvestPatch =
      mergedAuto?.reinvest && typeof mergedAuto.reinvest === "object"
        ? (mergedAuto.reinvest as { enabled?: boolean })
        : null;
    if (reinvestPatch?.enabled === true) {
      const autoEnabled =
        mergedAuto?.enabled === true ||
        (prevAr?.enabled === true && mergedAuto?.enabled !== false);
      if (!autoEnabled) {
        return reply.status(400).send({ error: "reinvest_requires_auto_rebalance" });
      }
      if (!(await userHasActivePkWallet(db, req.userId!))) {
        return reply.status(400).send({ error: "reinvest_pk_only" });
      }
    }
  }
  await db
    .update(positions)
    .set(upd)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)));
  const [updated] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, id), eq(positions.userId, req.userId!)))
    .limit(1);
  return {
    ok: true,
    position: updated
      ? {
          ...updated,
          performance: computePositionPerformance(updated.automation, updated.chainId),
        }
      : null,
  };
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
  if (!isSupportedChainId(p.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }

  const recipient = w.executorAddress as `0x${string}`;
  const tokenId = BigInt(p.nftTokenId);

  if (body.data.operation === "collect") {
    const auto = parseAutoRebalanceSettings(p.automation);
    if (
      auto.reinvest.enabled ||
      isReinvestInFlightAutomation(p.automation) ||
      (await hasPendingReinvestJob(db, p.id))
    ) {
      return reply.status(400).send({ error: "collect_blocked_reinvest_enabled" });
    }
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

    let onchain: PositionOnchainSnapshot;
    try {
      const pc = getPublicClient(p.chainId, env);
      onchain = await readPositionSnapshot(pc, p.chainId, tokenId);
    } catch (e) {
      return reply.status(400).send({
        error: "position_read_failed",
        detail: e instanceof Error ? e.message : String(e),
      });
    }
    const calls = buildPositionCloseCalls(p.chainId, tokenId, recipient, onchain).map((c) => ({
      chainId: c.chainId,
      to: c.to,
      data: c.data,
      value: c.value.toString(),
    }));

    return {
      mode: "wc" as const,
      calls,
    };
  }

  if (body.data.operation === "rebalance") {
    try {
      await enforceRebalanceSolvency(db, req.userId!);
    } catch (e) {
      if (e instanceof InsufficientCreditForRebalanceError) {
        return reply.status(402).send({ error: e.code });
      }
      throw e;
    }
    if (w.mode === "pk") {
      return { mode: "pk" as const, operation: "rebalance" as const, chainId: p.chainId };
    }

    const publicClient = getPublicClient(p.chainId, env);
    const built = await buildRebalanceTxCalls(publicClient, {
      chainId: p.chainId,
      recipient,
      nftTokenId: tokenId,
      automation,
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
  if (!isSupportedChainId(p.chainId)) {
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
      const auto = parseAutoRebalanceSettings(p.automation);
      if (
        auto.reinvest.enabled ||
        isReinvestInFlightAutomation(p.automation) ||
        (await hasPendingReinvestJob(db, p.id))
      ) {
        return reply.status(400).send({ error: "collect_blocked_reinvest_enabled" });
      }
      const call = encodeCollectCalldata(p.chainId, tokenId, recipient);
      const hash = await walletClient.sendTransaction({
        account: derived,
        chain,
        to: call.to,
        data: call.data,
        value: call.value,
      });
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: 2_000,
        timeout: 600_000,
      });
      if (receipt.status !== "success") {
        throw new Error(`chain_tx_reverted:${hash}`);
      }
      const automationBase =
        p.automation && typeof p.automation === "object"
          ? ({ ...(p.automation as Record<string, unknown>) } as Record<string, unknown>)
          : {};
      const feeSettle = await applyManualActionFee(db, env, {
        userId: req.userId!,
        positionId: p.id,
        chainId: p.chainId,
        nftTokenId: p.nftTokenId,
        automation: automationBase,
        operation: "collect",
        idempotencyKey: hash,
      });
      const [pFresh] = await db
        .select()
        .from(positions)
        .where(eq(positions.id, p.id))
        .limit(1);
      if (pFresh) {
        await syncPositionFromChain(db, env, pFresh, { skipExternalFeeCheck: true });
      }
      return {
        txHash: hash,
        chainId: p.chainId,
        operation: body.data.operation,
        feeUsd: feeSettle.feeUsd ? serializeUsdRational(feeSettle.feeUsd) : null,
        usdCreditBalance: feeSettle.usdCreditBalance,
      };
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

    let txCalls: RebalanceEncodedCall[] | null = null;
    if (body.data.operation === "close") {
      /* Dynamic exit loop — built below after nonce init. */
    } else if (body.data.operation === "rebalance") {
      try {
        await enforceRebalanceSolvency(db, req.userId!);
      } catch (e) {
        if (e instanceof InsufficientCreditForRebalanceError) {
          return reply.status(402).send({ error: e.code });
        }
        throw e;
      }
      const automationBase =
        p.automation && typeof p.automation === "object"
          ? (p.automation as Record<string, unknown>)
          : {};
      const autoOn =
        automationBase.autoRebalance &&
        typeof automationBase.autoRebalance === "object" &&
        (automationBase.autoRebalance as Record<string, unknown>).enabled === true;
      if (autoOn) {
        return reply.status(400).send({
          error: "use_worker_enqueue",
          detail: "Use POST /positions/:id/rebalance/enqueue when auto-rebalance is enabled",
        });
      }
      let stampedAutomation = stampSegmentCloseFromAutomation(automationBase, p.chainId);
      if (!stampedAutomation) stampedAutomation = automationBase;
      stampedAutomation = markRebalanceInFlight(stampedAutomation, "manual_rebalance");
      await db
        .update(positions)
        .set({ automation: stampedAutomation })
        .where(eq(positions.id, p.id));
      p.automation = stampedAutomation;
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
    } else {
      return reply.status(400).send({ error: "unsupported_operation" });
    }

    const txHashes: string[] = [];
    let lastReceipt: Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>> | null =
      null;
    let nonce = await publicClient.getTransactionCount({
      address: derived.address,
      blockTag: "latest",
    });

    const broadcastPkCall = async (call: RebalanceEncodedCall): Promise<void> => {
      let activeCall = call;
      if (body.data.operation === "rebalance" && activeCall.data.startsWith("0x88316456")) {
        try {
          const decoded = decodeFunctionData({ abi: npmAbi, data: activeCall.data });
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
            const [bal0, bal1] = await Promise.all([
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
            ]);
            const capped0 = bal0 < m.amount0Desired ? bal0 : m.amount0Desired;
            const capped1 = bal1 < m.amount1Desired ? bal1 : m.amount1Desired;
            if (capped0 === 0n && capped1 === 0n) {
              throw new Error("rebalance_mint_no_tokens");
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
              activeCall = {
                chainId: remint.chainId,
                to: remint.to,
                data: remint.data,
                value: remint.value,
              };
            }
          }
        } catch (e) {
          if (e instanceof Error && e.message === "rebalance_mint_no_tokens") {
            throw e;
          }
          /* ignore decode/read errors */
        }
      }
      const fees = await publicClient.estimateFeesPerGas();
      const gas = await publicClient.estimateGas({
        account: derived.address,
        to: activeCall.to,
        data: activeCall.data,
        value: activeCall.value,
        nonce,
      });
      const gasBuffered = gas + (gas * EXECUTE_GAS_BUFFER_BPS) / 10_000n + EXECUTE_GAS_BUFFER_FLOOR;

      const hash = await sendPkTxWithExplicitNonce(walletClient, derived, chain, {
        to: activeCall.to,
        data: activeCall.data,
        value: activeCall.value,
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
      lastReceipt = receipt;
      nonce += 1;
    };

    if (body.data.operation === "close") {
      const maxExitSteps = 8;
      for (let step = 0; step < maxExitSteps; step += 1) {
        let snap: PositionOnchainSnapshot;
        try {
          snap = await readPositionSnapshot(publicClient, p.chainId, tokenId);
        } catch (e) {
          return reply.status(400).send({
            error: "position_read_failed",
            detail: e instanceof Error ? e.message : String(e),
          });
        }
        const next = buildNextCloseExitCall(p.chainId, tokenId, recipient, snap);
        if (next === null) break;
        await broadcastPkCall(next);
      }
      let preBurn: PositionOnchainSnapshot;
      try {
        preBurn = await readPositionSnapshot(publicClient, p.chainId, tokenId);
      } catch (e) {
        return reply.status(400).send({
          error: "position_read_failed",
          detail: e instanceof Error ? e.message : String(e),
        });
      }
      if (!isPositionClearedForBurn(preBurn)) {
        return reply.status(400).send({
          error: "close_not_cleared",
          detail: `Position still has liquidity=${preBurn.liquidity} tokensOwed0=${preBurn.tokensOwed0} tokensOwed1=${preBurn.tokensOwed1}. Refresh sync and retry close.`,
        });
      }
      await broadcastPkCall(encodeBurnCalldata(p.chainId, tokenId));
    } else {
      if (!txCalls) {
        return reply.status(400).send({ error: "unsupported_operation" });
      }
      for (const call of txCalls) {
        try {
          await broadcastPkCall(call);
        } catch (e) {
          if (e instanceof Error && e.message === "rebalance_mint_no_tokens") {
            return reply.status(400).send({
              error: "rebalance_mint_no_tokens",
              detail: "No token0/token1 balance left for mint after exit and swap; sync the position and retry.",
            });
          }
          throw e;
        }
      }
    }

    const manualOp: ManualFeeOperation | null =
      body.data.operation === "close" || body.data.operation === "rebalance"
        ? body.data.operation
        : null;

    let feeSettle: Awaited<ReturnType<typeof applyManualActionFee>> | null = null;
    if (manualOp) {
      const automationBase =
        p.automation && typeof p.automation === "object"
          ? ({ ...(p.automation as Record<string, unknown>) } as Record<string, unknown>)
          : {};
      const idem = txHashes[0] ?? `${p.id}:${manualOp}:${Date.now()}`;
      feeSettle = await applyManualActionFee(db, env, {
        userId: req.userId!,
        positionId: p.id,
        chainId: p.chainId,
        nftTokenId: p.nftTokenId,
        automation: automationBase,
        operation: manualOp,
        idempotencyKey: idem,
      });
    }

    if (body.data.operation === "rebalance" && lastReceipt) {
      const lastHash = txHashes[txHashes.length - 1];
      if (lastHash) {
        await applyRebalanceMintTokenIdUpdate(db, env, {
          positionId: p.id,
          chainId: p.chainId,
          oldNftTokenId: p.nftTokenId,
          lastTxHash: lastHash,
          executorAddress: recipient,
        });
      }
    }

    const [pForSync] = await db
      .select()
      .from(positions)
      .where(eq(positions.id, p.id))
      .limit(1);
    if (pForSync && (manualOp || body.data.operation === "rebalance")) {
      await syncPositionFromChain(db, env, pForSync, { skipExternalFeeCheck: true });
    }

    if (body.data.operation === "close") {
      const automationBase =
        pForSync?.automation && typeof pForSync.automation === "object"
          ? (pForSync.automation as Record<string, unknown>)
          : p.automation && typeof p.automation === "object"
            ? (p.automation as Record<string, unknown>)
            : {};
      await db
        .update(positions)
        .set({
          status: "closed",
          automation: markAutomationAfterManualClose(automationBase),
        })
        .where(eq(positions.id, p.id));
    }

    return {
      txHashes,
      chainId: p.chainId,
      operation: body.data.operation,
      feeUsd: feeSettle?.feeUsd ? serializeUsdRational(feeSettle.feeUsd) : null,
      usdCreditBalance: feeSettle?.usdCreditBalance ?? (await getUsdCreditBalance(db, req.userId!)),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return reply.status(502).send({ error: "tx_send_failed", detail: msg });
  }
});

/** Plan pre-mint swap from wallet balances (full-wallet / create-position). */
app.post("/positions/pre-mint-swap/plan", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      chainId: z.number().int(),
      token0: z.string(),
      token1: z.string(),
      fee: z.number().int(),
      tickLower: z.number().int(),
      tickUpper: z.number().int(),
      sqrtPriceX96: z.coerce.bigint(),
      balance0: z.coerce.bigint(),
      balance1: z.coerce.bigint(),
      mode: z.enum(["heuristic", "exact"]).optional(),
      ticksBelow: z.number().int().min(0).optional(),
      ticksAbove: z.number().int().min(0).optional(),
    })
    .safeParse(req.body);

  if (!body.success) return reply.status(400).send({ error: "invalid_body" });

  const b = body.data;
  if (!isSupportedChainId(b.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (!isAddress(b.token0) || !isAddress(b.token1)) {
    return reply.status(400).send({ error: "bad_token" });
  }

  const token0 = b.token0 as `0x${string}`;
  const token1 = b.token1 as `0x${string}`;
  const { quoterV2 } = getUniswapV3Addresses(b.chainId);
  const publicClient = getPublicClient(b.chainId, env);

  const planned = await planPreMintSwapForBalances(publicClient, {
    mode: b.mode ?? "exact",
    token0,
    token1,
    quoterV2,
    fee: b.fee,
    total0: b.balance0,
    total1: b.balance1,
    sqrtP: b.sqrtPriceX96,
    tickLower: b.tickLower,
    tickUpper: b.tickUpper,
    ticksBelow: b.ticksBelow,
    ticksAbove: b.ticksAbove,
  });

  if (!planned.ok) {
    return reply.status(400).send({ error: planned.error, detail: planned.detail });
  }

  const swap =
    planned.swap === null
      ? null
      : {
          tokenIn: planned.swap.tokenInIsToken0 ? token0 : token1,
          tokenOut: planned.swap.tokenInIsToken0 ? token1 : token0,
          amountIn: planned.swap.amountIn.toString(),
          tokenInIsToken0: planned.swap.tokenInIsToken0,
          quotedAmountOut: planned.swap.quotedAmountOut.toString(),
        };

  return {
    swap,
    mintPreview: {
      amount0Desired: planned.mintPreview.amount0Desired.toString(),
      amount1Desired: planned.mintPreview.amount1Desired.toString(),
      liquidity: planned.mintPreview.liquidity.toString(),
    },
    postSwapBalances: {
      balance0: planned.postSwapBalances.balance0.toString(),
      balance1: planned.postSwapBalances.balance1.toString(),
    },
  };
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

  if (!isSupportedChainId(b.chainId)) {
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

  // All calls must share one supported chain (mint/prepare always emits a single chain).
  if (!isSupportedChainId(firstCall.chainId)) {
    return reply.status(400).send({ error: "unsupported_chain" });
  }
  if (body.data.calls.some((c) => c.chainId !== firstCall.chainId)) {
    return reply.status(400).send({ error: "mixed_chain_calls" });
  }

  // The PK wallet signs whatever calls arrive here; restrict them to the exact
  // mint/prepare shapes with spender/recipient pinned to the user's own address.
  const callsAllowed = validateMintExecuteCalls(body.data.calls, {
    executorAddress: w.executorAddress,
  });
  if (!callsAllowed.ok) {
    return reply.status(400).send({ error: "call_not_allowed", detail: callsAllowed.error });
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

      const gas = await publicClient.estimateGas({
        account: derived.address,
        to: call.to as `0x${string}`,
        data: call.data as `0x${string}`,
        value,
        nonce: nextNonce,
      });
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
      if (receipt.status !== "success") {
        throw new Error(`chain_tx_reverted:${hash}`);
      }
      nextNonce += 1;
    }
    return { txHashes, chainId: firstCall.chainId };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    void insertClientDebugLog(db, {
      userId: req.userId!,
      sessionId: "529370",
      runId: "pre-fix",
      hypothesisId: "H1",
      location: "server.ts:POST /positions/mint/execute",
      message: "mint execute failed",
      data: { error: msg, chainId: firstCall.chainId },
    }).catch(() => {});
    return reply.status(502).send({ error: "tx_send_failed", detail: msg });
  }
});

app.post("/positions/:id/settle-platform-fee", { preHandler: requireUser }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const body = z
    .object({
      operation: z.enum(["collect", "close", "rebalance"]),
      idempotencyKey: z.string().min(8).max(200),
    })
    .safeParse(req.body);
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

  const automation =
    p.automation && typeof p.automation === "object"
      ? ({ ...(p.automation as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  const feeSettle = await applyManualActionFee(db, env, {
    userId: req.userId!,
    positionId: p.id,
    chainId: p.chainId,
    nftTokenId: p.nftTokenId,
    automation,
    operation: body.data.operation,
    idempotencyKey: body.data.idempotencyKey,
  });

  if (
    body.data.operation === "rebalance" &&
    w &&
    /^0x[a-fA-F0-9]{64}$/.test(body.data.idempotencyKey)
  ) {
    await applyRebalanceMintTokenIdUpdate(db, env, {
      positionId: p.id,
      chainId: p.chainId,
      oldNftTokenId: p.nftTokenId,
      lastTxHash: body.data.idempotencyKey,
      executorAddress: w.executorAddress as `0x${string}`,
    });
  }

  const [pFresh] = await db
    .select()
    .from(positions)
    .where(eq(positions.id, p.id))
    .limit(1);
  if (pFresh) {
    await syncPositionFromChain(db, env, pFresh, { skipExternalFeeCheck: true });
  }

  return {
    ok: true,
    feeUsd: feeSettle.feeUsd ? serializeUsdRational(feeSettle.feeUsd) : null,
    usdCreditBalance: feeSettle.usdCreditBalance,
  };
});

app.post("/tx/notify", { preHandler: requireUser }, async (req, reply) => {
  const body = z.object({ txHash: z.string(), chainId: z.number() }).safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  return { ok: true, received: body.data };
});

app.post("/debug/client-log", { preHandler: requireUser }, async (req, reply) => {
  const body = z
    .object({
      sessionId: z.string().min(1).max(64),
      runId: z.string().max(64).optional(),
      hypothesisId: z.string().max(64).optional(),
      location: z.string().min(1).max(200),
      message: z.string().min(1).max(500),
      data: z.record(z.unknown()).optional(),
      timestamp: z.number().optional(),
    })
    .safeParse(req.body);
  if (!body.success) return reply.status(400).send({ error: "invalid_body" });
  try {
    await insertClientDebugLog(db, {
      userId: req.userId!,
      sessionId: body.data.sessionId,
      runId: body.data.runId,
      hypothesisId: body.data.hypothesisId,
      location: body.data.location,
      message: body.data.message,
      data: body.data.data,
    });
  } catch (e) {
    app.log.warn({ err: e }, "client_debug_log_insert_failed");
  }
  return { ok: true };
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
