import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { jobs, positions, wallets } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { AutoRebalanceSlotLimitError } from "../billing/subscriptionSlots.js";
import {
  InsufficientCreditForRebalanceError,
  enforceRebalanceSolvency,
} from "../billing/platformFee.js";
import {
  stampSegmentCloseFromAutomation,
} from "../services/positionPerformanceService.js";
import { getPublicClient } from "../lib/rpc.js";
import { isSupportedChainId } from "../services/registry.js";
import { buildRebalanceTxCalls } from "../services/uniswap/rebalanceCalls.js";
import { buildRebalancePreview } from "../services/rebalance/rebalancePreview.js";
import {
  hideChainSegmentByUser,
  flattenChainHistoryForUser,
  buildAdminGroupsFromFlatSegments,
} from "../services/rebalance/chainHistoryService.js";
import {
  archivePosition,
  retryPositionRecovery,
  stopPositionRecovery,
} from "../services/rebalance/positionLifecycleService.js";
import {
  getInFlightRebalancePositionIds,
  hasPendingRebalanceJob,
  markRebalanceInFlight,
} from "../services/rebalance/rebalanceInFlight.js";
import {
  buildPositionRecoveryMeta,
  isChainHistoryHiddenByUser,
} from "../services/rebalance/rebalanceRecovery.js";
import { mergeRebalanceSagaPayload, parseRebalanceSaga } from "../worker/rebalanceSaga.js";

async function loadOwnedPosition(
  db: Db,
  userId: string,
  positionId: string,
): Promise<(typeof positions.$inferSelect) | null> {
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, positionId), eq(positions.userId, userId)))
    .limit(1);
  return p ?? null;
}

async function loadActiveWallet(db: Db, userId: string) {
  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.revokedAt)))
    .orderBy(desc(wallets.createdAt))
    .limit(1);
  return w ?? null;
}

async function stampAndMarkManualRebalanceStart(
  db: Db,
  positionId: string,
  chainId: number,
  automation: Record<string, unknown> | null,
): Promise<Record<string, unknown>> {
  let next = automation ?? {};
  const stamped = stampSegmentCloseFromAutomation(next, chainId);
  if (stamped) next = stamped;
  next = markRebalanceInFlight(next, "manual_rebalance");
  await db.update(positions).set({ automation: next }).where(eq(positions.id, positionId));
  return next;
}

export function registerRebalanceRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    env: Env;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  },
): void {
  const { db, env, requireUser } = opts;

  app.post("/positions/:id/rebalance/preview", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = await loadOwnedPosition(db, req.userId!, id);
    if (!p) return reply.status(404).send({ error: "not_found" });
    const w = await loadActiveWallet(db, req.userId!);
    if (!w) return reply.status(400).send({ error: "no_wallet" });
    if (!isSupportedChainId(p.chainId)) {
      return reply.status(400).send({ error: "unsupported_chain" });
    }
    try {
      await enforceRebalanceSolvency(db, req.userId!);
    } catch (e) {
      if (e instanceof InsufficientCreditForRebalanceError) {
        return reply.status(402).send({ error: e.code });
      }
      throw e;
    }
    const preview = await buildRebalancePreview(db, env, {
      position: p,
      wallet: w,
      userId: req.userId!,
    });
    if ("error" in preview) {
      return reply.status(400).send({ error: preview.error, detail: preview.detail });
    }
    return preview;
  });

  app.post("/positions/:id/rebalance/start", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = await loadOwnedPosition(db, req.userId!, id);
    if (!p) return reply.status(404).send({ error: "not_found" });
    const w = await loadActiveWallet(db, req.userId!);
    if (!w) return reply.status(400).send({ error: "no_wallet" });
    if (!isSupportedChainId(p.chainId)) {
      return reply.status(400).send({ error: "unsupported_chain" });
    }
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
    const autoEnabled =
      automationBase.autoRebalance &&
      typeof automationBase.autoRebalance === "object" &&
      (automationBase.autoRebalance as Record<string, unknown>).enabled === true;
    if (autoEnabled) {
      return reply.status(400).send({
        error: "use_worker_enqueue",
        detail: "Auto-rebalance enabled positions must use POST /positions/:id/rebalance/enqueue",
      });
    }

    const stampedAutomation = await stampAndMarkManualRebalanceStart(
      db,
      p.id,
      p.chainId,
      automationBase,
    );

    if (w.mode === "pk") {
      return {
        mode: "pk" as const,
        operation: "rebalance" as const,
        chainId: p.chainId,
      };
    }

    const publicClient = getPublicClient(p.chainId, env);
    const built = await buildRebalanceTxCalls(publicClient, {
      chainId: p.chainId,
      recipient: w.executorAddress as `0x${string}`,
      nftTokenId: BigInt(p.nftTokenId),
      automation: stampedAutomation,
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
  });

  app.post("/positions/:id/rebalance/enqueue", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = await loadOwnedPosition(db, req.userId!, id);
    if (!p) return reply.status(404).send({ error: "not_found" });
    const w = await loadActiveWallet(db, req.userId!);
    if (!w) return reply.status(400).send({ error: "no_wallet" });

    const automationBase =
      p.automation && typeof p.automation === "object"
        ? (p.automation as Record<string, unknown>)
        : {};
    const autoEnabled =
      automationBase.autoRebalance &&
      typeof automationBase.autoRebalance === "object" &&
      (automationBase.autoRebalance as Record<string, unknown>).enabled === true;
    if (!autoEnabled) {
      return reply.status(400).send({
        error: "auto_rebalance_disabled",
        detail: "Worker enqueue requires auto-rebalance to be enabled",
      });
    }

    try {
      await enforceRebalanceSolvency(db, req.userId!);
    } catch (e) {
      if (e instanceof InsufficientCreditForRebalanceError) {
        return reply.status(402).send({ error: e.code });
      }
      throw e;
    }

    if (await hasPendingRebalanceJob(db, p.id)) {
      return reply.status(409).send({ error: "rebalance_already_pending" });
    }

    await stampAndMarkManualRebalanceStart(db, p.id, p.chainId, automationBase);

    const payload = mergeRebalanceSagaPayload(null, { stage: "exit" });
    payload.source = "manual";

    const [job] = await db
      .insert(jobs)
      .values({
        type: "rebalance",
        positionId: p.id,
        userId: req.userId!,
        status: "pending",
        runAfter: new Date(),
        payload,
      })
      .returning();

    return {
      jobId: job!.id,
      status: job!.status,
    };
  });

  app.get("/positions/:id/rebalance/status", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = await loadOwnedPosition(db, req.userId!, id);
    if (!p) return reply.status(404).send({ error: "not_found" });

    const [job] = await db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.positionId, id),
          eq(jobs.type, "rebalance"),
          eq(jobs.userId, req.userId!),
        ),
      )
      .orderBy(desc(jobs.updatedAt))
      .limit(1);

    if (!job) {
      return {
        inFlight: false,
        job: null,
      };
    }

    const inFlight = job.status === "pending" || job.status === "running";
    const saga = parseRebalanceSaga(job.payload);

    return {
      inFlight,
      job: {
        id: job.id,
        status: job.status,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        lastError: job.lastError,
        sagaStage: saga?.stage ?? null,
        source:
          job.payload && typeof job.payload === "object"
            ? (job.payload as Record<string, unknown>).source ?? "auto"
            : "auto",
        updatedAt: job.updatedAt.toISOString(),
      },
    };
  });

  app.get("/positions/chain-history", { preHandler: requireUser }, async (req) => {
    const list = await db
      .select()
      .from(positions)
      .where(eq(positions.userId, req.userId!))
      .orderBy(desc(positions.createdAt));

    const visibleRows = list.filter((p) => {
      const st = p.status.trim().toLowerCase();
      if (st === "archived") return false;
      if (isChainHistoryHiddenByUser(p.automation)) return false;
      return true;
    });
    const segments = flattenChainHistoryForUser(visibleRows);
    const groups = buildAdminGroupsFromFlatSegments(segments, visibleRows);
    const inFlightIds = await getInFlightRebalancePositionIds(db, { userId: req.userId! });
    const rowById = new Map(visibleRows.map((p) => [p.id, p]));

    return {
      segments,
      positions: groups.map((group) => {
        const p = rowById.get(group.positionId);
        const rebalanceInFlight = inFlightIds.has(group.positionId);
        const recoveryMeta = p
          ? buildPositionRecoveryMeta({
              automation: p.automation,
              status: p.status,
              rebalanceInFlight,
            })
          : {
              recovering: false,
              recoveryActionable: false,
              recoveryLastFailureReason: null,
            };
        return {
          ...group,
          positionStatus: p?.status ?? null,
          ...recoveryMeta,
        };
      }),
    };
  });

  app.delete(
    "/positions/:id/chain-history/segments/:segmentIndex",
    { preHandler: requireUser },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const segmentIndex = Number((req.params as { segmentIndex: string }).segmentIndex);
      if (!Number.isInteger(segmentIndex) || segmentIndex < 0) {
        return reply.status(400).send({ error: "invalid_segment_index" });
      }

      const p = await loadOwnedPosition(db, req.userId!, id);
      if (!p) return reply.status(404).send({ error: "not_found" });

      const automation =
        p.automation && typeof p.automation === "object"
          ? (p.automation as Record<string, unknown>)
          : {};

      const { automation: next, hidden } = hideChainSegmentByUser(automation, segmentIndex);
      if (!hidden) {
        return reply.status(400).send({ error: "segment_not_found" });
      }

      await db.update(positions).set({ automation: next }).where(eq(positions.id, p.id));
      return { ok: true };
    },
  );

  app.get("/positions/rebalance-in-flight", { preHandler: requireUser }, async (req) => {
    const query = z
      .object({ chainId: z.coerce.number().int().optional() })
      .safeParse(req.query);

    const ids = await getInFlightRebalancePositionIds(db, {
      userId: req.userId!,
      chainId: query.success ? query.data.chainId : undefined,
    });
    return { positionIds: [...ids] };
  });

  app.post("/positions/:id/stop-recovery", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try {
      await stopPositionRecovery(db, id, req.userId!);
      return { ok: true };
    } catch (e) {
      if (e instanceof Error && e.message === "not_found") {
        return reply.status(404).send({ error: "not_found" });
      }
      throw e;
    }
  });

  app.post("/positions/:id/archive", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try {
      await archivePosition(db, id, req.userId!);
      return { ok: true };
    } catch (e) {
      if (e instanceof Error && e.message === "not_found") {
        return reply.status(404).send({ error: "not_found" });
      }
      throw e;
    }
  });

  app.post("/positions/:id/retry-recovery", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try {
      await enforceRebalanceSolvency(db, req.userId!);
    } catch (e) {
      if (e instanceof InsufficientCreditForRebalanceError) {
        return reply.status(402).send({ error: e.code });
      }
      if (e instanceof AutoRebalanceSlotLimitError) {
        return reply.status(402).send({ error: e.code });
      }
      throw e;
    }
    try {
      const enqueued = await retryPositionRecovery(db, env, id, req.userId!);
      return { ok: true, enqueued };
    } catch (e) {
      if (e instanceof Error) {
        if (e.message === "not_found") return reply.status(404).send({ error: "not_found" });
        if (e.message === "position_archived") {
          return reply.status(400).send({ error: "position_archived" });
        }
        if (e.message === "recovery_insufficient_wallet") {
          return reply.status(400).send({ error: "recovery_insufficient_wallet" });
        }
        if (e.message === "recovery_not_eligible") {
          return reply.status(400).send({ error: "recovery_not_eligible" });
        }
        if (e.message === "auto_rebalance_slot_limit") {
          return reply.status(402).send({ error: "auto_rebalance_slot_limit" });
        }
      }
      throw e;
    }
  });
}

export async function enrichPositionsWithRebalanceInFlight(
  db: Db,
  userId: string,
  positionIds: string[],
): Promise<Record<string, boolean>> {
  const ids = await getInFlightRebalancePositionIds(db, { userId, positionIds });
  const out: Record<string, boolean> = {};
  for (const id of positionIds) {
    out[id] = ids.has(id);
  }
  return out;
}
