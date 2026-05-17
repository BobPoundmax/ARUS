import {
  DEFAULT_PLATFORM_FEE_BPS,
  feesUncollectedUsdFromSync,
  initialFeeBillingSnapshot,
  parseFeeBillingSnapshot,
  platformFeeUsd,
  resetFeeBillingWatermark,
  serializeFeeBillingSnapshot,
  serializeUsdRational,
  shouldTreatAsExternalCollect,
  syncAmountsFromRecord,
  updateFeeBillingWatermark,
  usdRationalToNumber,
  type UsdRational,
} from "@arus/domain";
import { eq, type InferSelectModel } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { accountLedgerEntries, positions } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { getTokenMetaForSync } from "../services/positionPerformanceService.js";
import { getUsdCreditBalance } from "./balance.js";

export type ManualFeeOperation = "collect" | "close" | "rebalance";

export class InsufficientCreditForRebalanceError extends Error {
  readonly code = "insufficient_credit_for_rebalance" as const;
  constructor() {
    super("insufficient_credit_for_rebalance");
  }
}

function platformFeeBpsFromEnv(_env: Env): bigint {
  const raw = process.env.PLATFORM_FEE_BPS;
  if (raw === undefined || raw === "") return DEFAULT_PLATFORM_FEE_BPS;
  try {
    const n = BigInt(raw);
    if (n < 0n || n > 10_000n) return DEFAULT_PLATFORM_FEE_BPS;
    return n;
  } catch {
    return DEFAULT_PLATFORM_FEE_BPS;
  }
}

export function usdRationalToLedgerAmount(r: UsdRational): string {
  const n = usdRationalToNumber(r);
  if (n === null || !Number.isFinite(n) || n === 0) return "0";
  const neg = n < 0;
  const abs = Math.abs(n);
  const s = abs.toFixed(8).replace(/\.?0+$/, "") || "0";
  return neg ? `-${s}` : s;
}

export function computeUncollectedUsd(
  chainId: number,
  syncSnapshot: Record<string, unknown>,
): UsdRational | null {
  const meta = getTokenMetaForSync(chainId, syncSnapshot);
  if (!meta) return null;
  const sync = syncAmountsFromRecord(syncSnapshot);
  return feesUncollectedUsdFromSync(sync, meta);
}

function feeBillingFromAutomation(automation: Record<string, unknown>): ReturnType<typeof parseFeeBillingSnapshot> {
  return parseFeeBillingSnapshot(automation.feeBilling) ?? initialFeeBillingSnapshot();
}

function mergeFeeBilling(
  automation: Record<string, unknown>,
  snapshot: ReturnType<typeof parseFeeBillingSnapshot>,
): Record<string, unknown> {
  return {
    ...automation,
    feeBilling: serializeFeeBillingSnapshot(snapshot!),
  };
}

export async function debitPlatformFee(
  db: Db,
  params: {
    userId: string;
    amountUsd: UsdRational;
    type: "platform_fee_manual" | "platform_fee_external";
    reference: Record<string, unknown>;
    idempotencyKey: string;
  },
): Promise<boolean> {
  const feeN = usdRationalToNumber(params.amountUsd);
  if (feeN === null || feeN <= 0) return false;
  const amount = usdRationalToLedgerAmount({
    num: -params.amountUsd.num,
    den: params.amountUsd.den,
  });
  if (amount === "0" || amount === "-0") return false;

  await db
    .insert(accountLedgerEntries)
    .values({
      userId: params.userId,
      amount,
      currency: "USD_CREDIT",
      type: params.type,
      reference: params.reference,
      idempotencyKey: params.idempotencyKey,
    })
    .onConflictDoNothing({ target: accountLedgerEntries.idempotencyKey });
  return true;
}

export function creditBalanceIsZeroOrNegative(balanceStr: string): boolean {
  const n = Number(balanceStr);
  return !Number.isFinite(n) || n <= 0;
}

export async function enforceRebalanceSolvency(db: Db, userId: string): Promise<void> {
  const balance = await getUsdCreditBalance(db, userId);
  if (creditBalanceIsZeroOrNegative(balance)) {
    throw new InsufficientCreditForRebalanceError();
  }
}

export async function maybeDisableAutoRebalanceOnDebt(
  db: Db,
  row: InferSelectModel<typeof positions>,
): Promise<void> {
  const balance = await getUsdCreditBalance(db, row.userId);
  if (!creditBalanceIsZeroOrNegative(balance)) return;

  const automation =
    row.automation && typeof row.automation === "object"
      ? ({ ...(row.automation as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const prevAuto =
    automation.autoRebalance && typeof automation.autoRebalance === "object"
      ? (automation.autoRebalance as Record<string, unknown>)
      : {};
  if (prevAuto.enabled !== true) return;

  await db
    .update(positions)
    .set({
      automation: {
        ...automation,
        autoRebalance: { ...prevAuto, enabled: false },
      },
    })
    .where(eq(positions.id, row.id));
}

export type ApplyExternalCollectResult = {
  automation: Record<string, unknown>;
  charged: boolean;
  feeUsd: UsdRational | null;
};

export async function applyExternalCollectFeeIfNeeded(
  db: Db,
  env: Env,
  params: {
    userId: string;
    positionId: string;
    chainId: number;
    nftTokenId: string;
    automation: Record<string, unknown>;
    syncSnapshot: Record<string, unknown>;
    syncedAt: string;
  },
): Promise<ApplyExternalCollectResult> {
  const rateBps = platformFeeBpsFromEnv(env);
  const newUncollected = computeUncollectedUsd(params.chainId, params.syncSnapshot);
  const billing = feeBillingFromAutomation(params.automation);
  let automation = params.automation;
  let charged = false;
  let feeUsd: UsdRational | null = null;

  const prev = billing?.lastUncollectedUsd ?? null;
  if (prev && newUncollected && shouldTreatAsExternalCollect(prev, newUncollected)) {
    const fee = platformFeeUsd(prev, rateBps);
    feeUsd = fee;
    const idempotencyKey = `fee:${params.positionId}:external:${params.syncedAt}:${serializeUsdRational(prev).num}`;
    charged = await debitPlatformFee(db, {
      userId: params.userId,
      amountUsd: fee,
      type: "platform_fee_external",
      idempotencyKey,
      reference: {
        positionId: params.positionId,
        chainId: params.chainId,
        nftTokenId: params.nftTokenId,
        reason: "external_collect",
        basisUsd: serializeUsdRational(prev),
        rateBps: rateBps.toString(),
      },
    });
  }

  const nextBilling = updateFeeBillingWatermark(
    billing ?? initialFeeBillingSnapshot(),
    newUncollected,
    params.syncedAt,
  );
  automation = mergeFeeBilling(automation, nextBilling);

  if (charged) {
    const [fresh] = await db
      .select()
      .from(positions)
      .where(eq(positions.id, params.positionId))
      .limit(1);
    if (fresh) {
      await maybeDisableAutoRebalanceOnDebt(db, { ...fresh, automation });
    }
  }

  return { automation, charged, feeUsd };
}

export function applyFeeBillingWatermarkOnly(
  automation: Record<string, unknown>,
  chainId: number,
  syncSnapshot: Record<string, unknown>,
  syncedAt: string,
): Record<string, unknown> {
  const newUncollected = computeUncollectedUsd(chainId, syncSnapshot);
  const billing = feeBillingFromAutomation(automation);
  return mergeFeeBilling(
    automation,
    updateFeeBillingWatermark(billing ?? initialFeeBillingSnapshot(), newUncollected, syncedAt),
  );
}

export type ApplyManualActionFeeResult = {
  automation: Record<string, unknown>;
  feeUsd: UsdRational | null;
  usdCreditBalance: string;
  charged: boolean;
};

export async function applyManualActionFee(
  db: Db,
  env: Env,
  params: {
    userId: string;
    positionId: string;
    chainId: number;
    nftTokenId: string;
    automation: Record<string, unknown>;
    operation: ManualFeeOperation;
    idempotencyKey: string;
    syncedAt?: string;
  },
): Promise<ApplyManualActionFeeResult> {
  const rateBps = platformFeeBpsFromEnv(env);
  const syncRecord =
    params.automation.syncSnapshot && typeof params.automation.syncSnapshot === "object"
      ? (params.automation.syncSnapshot as Record<string, unknown>)
      : null;

  let basis: UsdRational | null = null;
  if (syncRecord) {
    basis = computeUncollectedUsd(params.chainId, syncRecord);
  }

  let automation = params.automation;
  let feeUsd: UsdRational | null = null;
  let charged = false;

  if (basis && basis.num > 0n) {
    const fee = platformFeeUsd(basis, rateBps);
    feeUsd = fee;
    const idem = `fee:${params.positionId}:manual:${params.operation}:${params.idempotencyKey}`;
    charged = await debitPlatformFee(db, {
      userId: params.userId,
      amountUsd: fee,
      type: "platform_fee_manual",
      idempotencyKey: idem,
      reference: {
        positionId: params.positionId,
        chainId: params.chainId,
        nftTokenId: params.nftTokenId,
        reason: `manual_${params.operation}`,
        basisUsd: serializeUsdRational(basis),
        rateBps: rateBps.toString(),
      },
    });
  }

  const at = params.syncedAt ?? new Date().toISOString();
  automation = mergeFeeBilling(automation, resetFeeBillingWatermark(at));

  await db
    .update(positions)
    .set({ automation })
    .where(eq(positions.id, params.positionId));

  const [row] = await db.select().from(positions).where(eq(positions.id, params.positionId)).limit(1);
  if (row) {
    await maybeDisableAutoRebalanceOnDebt(db, row);
  }

  const usdCreditBalance = await getUsdCreditBalance(db, params.userId);
  return { automation, feeUsd, usdCreditBalance, charged };
}
