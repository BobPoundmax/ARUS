import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { jobs, positions, wallets } from "../db/schema.js";
import type { Db } from "../db/client.js";
import type { Env } from "../lib/env.js";
import { decryptPrivateKey } from "../lib/pkCrypto.js";
import { getChain, getPublicClient, getWalletClient } from "../lib/rpc.js";
import { parseAutoRebalanceSettings, parseSyncSnapshot, shouldTriggerAutoRebalance } from "../services/uniswap/autoRebalance.js";
import { buildRebalanceTxCalls } from "../services/uniswap/rebalanceCalls.js";
import { syncPositionFromChain } from "../services/uniswap/syncPosition.js";

/** One cron or poll pass: claim pending jobs and run sync (on-chain read). */
export async function runWorkerTick(db: Db, env: Env): Promise<{ processed: number }> {
  const now = new Date();
  const pending = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.status, "pending"), lte(jobs.runAfter, now)))
    .limit(20);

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
        await syncPositionFromChain(db, env, p);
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
        if (!w || !w.encPayload) throw new Error("pk_wallet_required_for_auto_rebalance");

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

        const pkHex = decryptPrivateKey(w.encPayload, env.PK_ENCRYPTION_KEY) as `0x${string}`;
        const account = privateKeyToAccount(pkHex);
        if (account.address.toLowerCase() !== w.executorAddress.toLowerCase()) {
          throw new Error("wallet_mismatch");
        }
        const chain = getChain(p.chainId);
        if (!chain) throw new Error("unsupported_chain");
        const walletClient = getWalletClient(p.chainId, env, pkHex);
        const publicClient = getPublicClient(p.chainId, env);

        const recipient = w.executorAddress as `0x${string}`;
        const tokenId = BigInt(p.nftTokenId);
        const built = await buildRebalanceTxCalls(publicClient, {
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

  return { processed };
}
