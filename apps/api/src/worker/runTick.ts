import { and, desc, eq, isNull, lte, type SQL } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { jobs, positions, wallets } from "../db/schema.js";
import type { Db } from "../db/client.js";
import type { Env } from "../lib/env.js";
import { decryptPrivateKey } from "../lib/pkCrypto.js";
import { getChain, getPublicClient, getWalletClient } from "../lib/rpc.js";
import { parseAutoRebalanceSettings, parseSyncSnapshot, shouldTriggerAutoRebalance } from "../services/uniswap/autoRebalance.js";
import { buildRebalanceTxCalls } from "../services/uniswap/rebalanceCalls.js";
import { syncPositionFromChain } from "../services/uniswap/syncPosition.js";

const JOB_BATCH_LIMIT = 20;

/** Injected dependencies (overridable in tests). */
export const workerTickDeps = {
  syncPositionFromChain,
  buildRebalanceTxCalls,
  getPublicClient,
  getWalletClient,
  decryptPrivateKey,
  privateKeyToAccount,
};

export type RunWorkerTickOptions = {
  /** Skip phase 0 (used by tests that seed jobs directly). */
  skipEnqueueAutoRebalanceSyncJobs?: boolean;
};

export async function hasPendingSyncForPosition(db: Db, positionId: string): Promise<boolean> {
  const dup = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.type, "sync"), eq(jobs.positionId, positionId), eq(jobs.status, "pending")))
    .limit(1);
  return dup.length > 0;
}

/**
 * Enqueue one pending `sync` job per active position with auto-rebalance enabled,
 * unless a pending `sync` for that position already exists.
 */
export async function enqueueAutoRebalanceSyncJobs(db: Db): Promise<number> {
  const rows = await db.select().from(positions).where(eq(positions.status, "active"));
  let inserted = 0;
  for (const p of rows) {
    const auto = parseAutoRebalanceSettings(p.automation);
    if (!auto.enabled) continue;
    if (await hasPendingSyncForPosition(db, p.id)) continue;
    await db.insert(jobs).values({
      type: "sync",
      positionId: p.id,
      userId: p.userId,
      status: "pending",
      runAfter: new Date(),
    });
    inserted += 1;
  }
  return inserted;
}

async function processOnePendingBatch(
  db: Db,
  env: Env,
  opts?: { rebalanceOnly?: boolean },
): Promise<number> {
  const now = new Date();
  const pendingWhere = opts?.rebalanceOnly
    ? and(eq(jobs.type, "rebalance"), eq(jobs.status, "pending"), lte(jobs.runAfter, now))
    : and(eq(jobs.status, "pending"), lte(jobs.runAfter, now));
  const pending = await db.select().from(jobs).where(pendingWhere).limit(JOB_BATCH_LIMIT);

  let processed = 0;
  for (const job of pending) {
    await db
      .update(jobs)
      .set({ status: "running", updatedAt: new Date() })
      .where(eq(jobs.id, job.id));

    try {
      if (job.type === "sync") {
        if (!job.positionId) {
          throw new Error("sync_job_missing_position_id");
        }
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) {
          throw new Error("position_not_found");
        }
        await workerTickDeps.syncPositionFromChain(db, env, p);
        const [fresh] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, p.id))
          .limit(1);
        if (fresh) {
          const auto = parseAutoRebalanceSettings(fresh.automation);
          const sync = parseSyncSnapshot(fresh.automation);
          if (shouldTriggerAutoRebalance(auto, sync)) {
            const existing = await db
              .select({ id: jobs.id })
              .from(jobs)
              .where(
                and(
                  eq(jobs.type, "rebalance"),
                  eq(jobs.positionId, fresh.id),
                  eq(jobs.status, "pending"),
                ),
              )
              .limit(1);
            if (!existing[0]) {
              await db.insert(jobs).values({
                type: "rebalance",
                positionId: fresh.id,
                userId: fresh.userId,
                status: "pending",
                runAfter: new Date(),
              });
            }
          }
        }
        await db
          .update(jobs)
          .set({
            status: "completed",
            updatedAt: new Date(),
            lastError: null,
          })
          .where(eq(jobs.id, job.id));
        processed += 1;
      } else if (job.type === "rebalance") {
        if (!job.positionId || !job.userId) {
          throw new Error("rebalance_job_missing_context");
        }
        const [p] = await db
          .select()
          .from(positions)
          .where(eq(positions.id, job.positionId))
          .limit(1);
        if (!p) throw new Error("position_not_found");
        const [w] = await db
          .select()
          .from(wallets)
          .where(and(eq(wallets.userId, job.userId), isNull(wallets.revokedAt), eq(wallets.mode, "pk")))
          .orderBy(desc(wallets.createdAt))
          .limit(1);
        if (!w || !w.encPayload) {
          await db
            .update(jobs)
            .set({
              status: "failed",
              attempts: job.maxAttempts,
              lastError: "pk_wallet_required",
              updatedAt: new Date(),
            })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const auto = parseAutoRebalanceSettings(p.automation);
        const sync = parseSyncSnapshot(p.automation);
        if (!shouldTriggerAutoRebalance(auto, sync)) {
          await db
            .update(jobs)
            .set({ status: "completed", updatedAt: new Date(), lastError: null })
            .where(eq(jobs.id, job.id));
          processed += 1;
          continue;
        }

        const pkHex = workerTickDeps.decryptPrivateKey(w.encPayload, env.PK_ENCRYPTION_KEY) as `0x${string}`;
        const account = workerTickDeps.privateKeyToAccount(pkHex);
        if (account.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
          throw new Error("wallet_mismatch");
        }
        const chain = getChain(p.chainId);
        if (!chain) throw new Error("unsupported_chain");
        const walletClient = workerTickDeps.getWalletClient(p.chainId, env, pkHex);
        const publicClient = workerTickDeps.getPublicClient(p.chainId, env);

        const recipient = w.executorAddress as `0x${string}`;
        const tokenId = BigInt(p.nftTokenId);
        const built = await workerTickDeps.buildRebalanceTxCalls(publicClient, {
          chainId: p.chainId,
          recipient,
          nftTokenId: tokenId,
          automation: p.automation,
        });
        if (!("calls" in built)) {
          throw new Error(built.detail ? `${built.error}:${built.detail}` : built.error);
        }
        const txCalls = built.calls;
        let nonce = await publicClient.getTransactionCount({
          address: account.address,
          blockTag: "latest",
        });
        for (const call of txCalls) {
          const hash = await walletClient.sendTransaction({
            account,
            chain,
            to: call.to,
            data: call.data,
            value: call.value,
            nonce,
          });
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
        await db
          .update(jobs)
          .set({ status: "completed", updatedAt: new Date(), lastError: null })
          .where(eq(jobs.id, job.id));
        processed += 1;
      } else {
        await db
          .update(jobs)
          .set({
            status: "pending",
            attempts: job.attempts + 1,
            lastError: "unsupported job type in MVP stub",
            updatedAt: new Date(),
          })
          .where(eq(jobs.id, job.id));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db
        .update(jobs)
        .set({
          status: job.attempts + 1 >= job.maxAttempts ? "dead" : "pending",
          attempts: job.attempts + 1,
          lastError: msg,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
    }
  }

  return processed;
}

/**
 * One cron or poll pass:
 * - Phase 0: enqueue pending `sync` jobs for active positions with auto-rebalance enabled (deduped).
 * - Phase 1: claim and run up to JOB_BATCH_LIMIT pending jobs (sync reads chain; may enqueue rebalance).
 * - Phase 2: second batch so rebalance jobs created in phase 1 can run in the same tick without waiting for the next cron.
 */
export async function runWorkerTick(
  db: Db,
  env: Env,
  options?: RunWorkerTickOptions,
): Promise<{ processed: number }> {
  if (!options?.skipEnqueueAutoRebalanceSyncJobs) {
    await enqueueAutoRebalanceSyncJobs(db);
  }
  const a = await processOnePendingBatch(db, env);
  const b = await processOnePendingBatch(db, env, { rebalanceOnly: true });
  return { processed: a + b };
}

/** Walk SQL chunks and collect bound parameter values (for test doubles / introspection). */
export function collectParamValuesFromSqlCondition(cond: unknown): unknown[] {
  if (!cond || typeof cond !== "object") return [];
  const sqlObj =
    "getSQL" in cond && typeof (cond as { getSQL: () => SQL }).getSQL === "function"
      ? (cond as { getSQL: () => SQL }).getSQL()
      : (cond as SQL);
  if (!sqlObj || typeof sqlObj !== "object" || !("queryChunks" in sqlObj)) return [];
  const acc: unknown[] = [];
  const isParamLike = (ch: unknown): ch is { value: unknown } =>
    !!ch &&
    typeof ch === "object" &&
    "value" in ch &&
    "encoder" in ch &&
    !("queryChunks" in (ch as object));
  const walk = (chunks: unknown[]) => {
    for (const ch of chunks) {
      if (isParamLike(ch)) {
        acc.push(ch.value);
      }
      if (ch && typeof ch === "object" && "queryChunks" in (ch as object)) {
        walk((ch as SQL).queryChunks);
      }
    }
  };
  walk(sqlObj.queryChunks);
  return acc;
}
