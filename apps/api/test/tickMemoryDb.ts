import { randomUUID } from "node:crypto";
import { accountLedgerEntries, jobs, positions, profiles, wallets } from "../src/db/schema.js";
import type { Db } from "../src/db/client.js";
import { collectParamValuesFromSqlCondition } from "../src/worker/runTick.js";

export type MemJob = {
  id: string;
  type: string;
  positionId: string | null;
  userId: string | null;
  status: string;
  runAfter: Date;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  payload: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MemPos = {
  id: string;
  userId: string;
  chainId: number;
  nftTokenId: string;
  status: string;
  automation: Record<string, unknown> | null;
  poolAddress?: string | null;
  label?: string | null;
  createdAt?: Date;
};

export type MemWallet = {
  id: string;
  userId: string;
  mode: string;
  executorAddress: string;
  encPayload: string | null;
  revokedAt: Date | null;
  createdAt: Date;
};

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Bounded scan for UUID strings (Drizzle SQL graphs may be cyclic). */
function extractUuidsFromUnknown(cond: unknown): string[] {
  const out = new Set<string>();
  const seen = new Set<unknown>();
  const queue: unknown[] = [cond];
  let budget = 800;
  while (queue.length > 0 && budget-- > 0) {
    const v = queue.shift();
    if (v === null || v === undefined) continue;
    if (typeof v === "string") {
      if (uuidRe.test(v)) out.add(v);
      continue;
    }
    if (typeof v !== "object") continue;
    if (seen.has(v)) continue;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) queue.push(x);
      continue;
    }
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      queue.push(o[k]);
    }
  }
  return [...out];
}

function jobsLimit1Rows(
  state: { jobs: MemJob[]; positions: MemPos[] },
  cond: unknown,
): Array<{ id: string }> {
  const params = collectParamValuesFromSqlCondition(cond).filter((p): p is string => typeof p === "string");
  const uuids = extractUuidsFromUnknown(cond);
  const pid =
    uuids.find((u) => state.positions.some((p) => p.id === u)) ?? uuids.find((u) => uuidRe.test(u));
  if (!pid) return [];

  const wantsSync = params.includes("sync") && params.includes("pending");
  const wantsRebalancePending = params.includes("rebalance") && params.includes("pending");
  const wantsRebalanceActive =
    params.includes("rebalance") &&
    (params.includes("pending") || params.includes("running"));
  if (wantsSync) {
    const hit = state.jobs
      .filter((j) => j.type === "sync" && j.status === "pending" && j.positionId === pid)
      .slice(0, 1)
      .map((j) => ({ id: j.id }));
    if (hit.length) return hit;
  }
  if (wantsRebalanceActive) {
    const hit = state.jobs
      .filter(
        (j) =>
          j.type === "rebalance" &&
          j.positionId === pid &&
          (j.status === "pending" || j.status === "running"),
      )
      .slice(0, 1)
      .map((j) => ({ id: j.id }));
    if (hit.length) return hit;
  }
  if (wantsRebalancePending) {
    const hit = state.jobs
      .filter((j) => j.type === "rebalance" && j.status === "pending" && j.positionId === pid)
      .slice(0, 1)
      .map((j) => ({ id: j.id }));
    if (hit.length) return hit;
  }
  // Fallback when Param values are not visible: infer by pending jobs for this position.
  const syncDup = state.jobs
    .filter((j) => j.type === "sync" && j.status === "pending" && j.positionId === pid)
    .slice(0, 1)
    .map((j) => ({ id: j.id }));
  if (syncDup.length) return syncDup;
  return state.jobs
    .filter((j) => j.type === "rebalance" && j.status === "pending" && j.positionId === pid)
    .slice(0, 1)
    .map((j) => ({ id: j.id }));
}

function updateJobByCond(state: { jobs: MemJob[] }, cond: unknown, vals: Partial<MemJob>): void {
  let ids = collectParamValuesFromSqlCondition(cond).filter((p): p is string => typeof p === "string" && uuidRe.test(p));
  if (ids.length === 0) {
    ids = extractUuidsFromUnknown(cond);
  }
  let jobId = ids.find((id) => state.jobs.some((j) => j.id === id));
  if (!jobId) {
    jobId = state.jobs.find((j) => j.status === "running")?.id;
  }
  if (!jobId) return;
  const j = state.jobs.find((x) => x.id === jobId);
  if (j) Object.assign(j, vals, { updatedAt: new Date() });
}

function updatePositionByCond(state: { positions: MemPos[] }, cond: unknown, vals: Partial<MemPos>): void {
  const ids = extractUuidsFromUnknown(cond).filter((id) => state.positions.some((p) => p.id === id));
  const pid = ids[0];
  if (!pid) return;
  const row = state.positions.find((x) => x.id === pid);
  if (row) Object.assign(row, vals);
}

/**
 * Minimal in-memory DB for worker tick tests (same table references as Drizzle schema).
 */
export type MemProfile = {
  userId: string;
  billingCreditPaused?: boolean;
};

export function createTickMemoryDb(init: {
  positions: MemPos[];
  jobs: MemJob[];
  wallets?: MemWallet[];
  profiles?: MemProfile[];
  /** USD credit balance returned by ledger sum queries (default: positive balance). */
  usdCreditBalance?: string;
}): Db {
  const usdCreditBalance = init.usdCreditBalance ?? "100";
  const state = {
    positions: init.positions.map((p) => ({ ...p })),
    jobs: init.jobs.map((j) => ({ ...j })),
    wallets: (init.wallets ?? []).map((w) => ({ ...w })),
    profiles: (init.profiles ?? []).map((p) => ({
      userId: p.userId,
      billingCreditPaused: p.billingCreditPaused ?? false,
    })),
  };

  const api = {
    _state: state,
    select(_fields?: unknown) {
      return {
        from(table: unknown) {
          if (table === positions) {
            return {
              where(cond?: unknown) {
                return {
                  limit: async (n: number) => {
                    const ids = extractUuidsFromUnknown(cond);
                    const pid = ids.find((id) => state.positions.some((p) => p.id === id));
                    if (pid) {
                      return state.positions.filter((p) => p.id === pid).slice(0, n);
                    }
                    const run = state.jobs.find((j) => j.status === "running");
                    if (!run?.positionId) return [];
                    return state.positions.filter((p) => p.id === run.positionId).slice(0, n);
                  },
                  then(onFulfilled?: (v: MemPos[]) => unknown, onRejected?: (e: unknown) => unknown) {
                    return Promise.resolve(
                      state.positions.filter((p) => p.status === "active" || p.status === "closed"),
                    ).then(
                      onFulfilled ?? ((x: MemPos[]) => x),
                      onRejected,
                    );
                  },
                };
              },
            };
          }
          if (table === jobs) {
            return {
              where(cond?: unknown) {
                const listPending = (n: number) => {
                  const now = new Date();
                  let list = state.jobs.filter((j) => j.status === "pending" && j.runAfter <= now);
                  const params = collectParamValuesFromSqlCondition(cond);
                  if (params.includes("rebalance")) {
                    list = list.filter((j) => j.type === "rebalance");
                  }
                  list.sort((a, b) => {
                    const byRun = a.runAfter.getTime() - b.runAfter.getTime();
                    if (byRun !== 0) return byRun;
                    return a.createdAt.getTime() - b.createdAt.getTime();
                  });
                  return list.slice(0, n);
                };
                return {
                  orderBy(..._ob: unknown[]) {
                    return {
                      limit: async (n: number) => listPending(n),
                    };
                  },
                  limit: async (n: number) => {
                    if (n === 1) {
                      return jobsLimit1Rows(state, cond);
                    }
                    return listPending(n);
                  },
                };
              },
            };
          }
          if (table === wallets) {
            return {
              where(_cond?: unknown) {
                return {
                  orderBy(_ob?: unknown) {
                    return {
                      limit: async (_n: number) => {
                        const run = state.jobs.find((j) => j.status === "running");
                        if (!run?.userId) return [];
                        return state.wallets
                          .filter((w) => w.userId === run.userId && !w.revokedAt && w.mode === "pk")
                          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
                          .slice(0, 1);
                      },
                    };
                  },
                };
              },
            };
          }
          if (table === profiles) {
            return {
              where(cond?: unknown) {
                const params = collectParamValuesFromSqlCondition(cond).filter(
                  (p): p is string => typeof p === "string" && uuidRe.test(p),
                );
                const extra = extractUuidsFromUnknown(cond);
                const wanted = new Set([...params, ...extra]);
                const rows =
                  wanted.size > 0
                    ? state.profiles.filter((p) => wanted.has(p.userId))
                    : state.profiles;
                return {
                  limit: async (n: number) => rows.slice(0, n),
                  then(
                    onFulfilled?: (v: typeof state.profiles) => unknown,
                    onRejected?: (e: unknown) => unknown,
                  ) {
                    return Promise.resolve(rows).then(onFulfilled ?? ((x) => x), onRejected);
                  },
                };
              },
            };
          }
          if (table === accountLedgerEntries) {
            return {
              where(_cond?: unknown) {
                return {
                  then(
                    onFulfilled?: (v: Array<{ total: string | null }>) => unknown,
                    onRejected?: (e: unknown) => unknown,
                  ) {
                    return Promise.resolve([{ total: usdCreditBalance }]).then(
                      onFulfilled ?? ((x) => x),
                      onRejected,
                    );
                  },
                };
              },
            };
          }
          throw new Error(`tickMemoryDb: unsupported from table`);
        },
      };
    },
    insert(table: unknown) {
      if (table === profiles) {
        return {
          values: (vals: Partial<MemProfile & { telegramChatId?: number }>) => {
            const existing = state.profiles.find((p) => p.userId === vals.userId);
            if (existing) {
              Object.assign(existing, vals);
            } else {
              state.profiles.push({
                userId: vals.userId!,
                billingCreditPaused: vals.billingCreditPaused ?? false,
              });
            }
            return {
              onConflictDoUpdate: () => ({
                then: (fn?: () => unknown) => {
                  if (fn) fn();
                  return Promise.resolve();
                },
              }),
              then: (fn?: () => unknown, rej?: (e: unknown) => unknown) =>
                Promise.resolve().then(fn ?? (() => undefined), rej),
            };
          },
        };
      }
      if (table !== jobs) throw new Error("tickMemoryDb: insert only jobs/profiles");
      return {
        values: (vals: Partial<MemJob>) => {
          const row: MemJob = {
            id: randomUUID(),
            type: vals.type ?? "sync",
            positionId: vals.positionId ?? null,
            userId: vals.userId ?? null,
            status: vals.status ?? "pending",
            runAfter: vals.runAfter ?? new Date(),
            attempts: vals.attempts ?? 0,
            maxAttempts: vals.maxAttempts ?? 5,
            lastError: vals.lastError ?? null,
            payload: vals.payload ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          state.jobs.push(row);
          return Promise.resolve();
        },
      };
    },
    update(table: unknown) {
      if (table === positions) {
        return {
          set: (vals: Partial<MemPos>) => ({
            where: async (cond: unknown) => {
              updatePositionByCond(state, cond, vals);
            },
          }),
        };
      }
      if (table === jobs) {
        return {
          set: (vals: Partial<MemJob>) => ({
            where: async (cond: unknown) => {
              updateJobByCond(state, cond, vals);
            },
          }),
        };
      }
      if (table === profiles) {
        return {
          set: (vals: Partial<MemProfile>) => ({
            where: async (cond: unknown) => {
              const ids = extractUuidsFromUnknown(cond);
              const uid = ids.find((id) => state.profiles.some((p) => p.userId === id));
              if (!uid) return;
              const row = state.profiles.find((p) => p.userId === uid);
              if (row) Object.assign(row, vals);
            },
          }),
        };
      }
      throw new Error("tickMemoryDb: update only jobs/positions/profiles");
    },
  };

  return api as unknown as Db;
}
