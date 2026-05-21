import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { nativeUsdRates, positions } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { parseAutoRebalanceSettings } from "../services/uniswap/autoRebalance.js";
import type { NativeUsdQuoteSource } from "./nativeUsdQuoteConfig.js";
import { getNativeUsdQuoteConfig } from "./nativeUsdQuoteConfig.js";
import { readUniswapUsdPerNative } from "./uniswapNativeUsdRate.js";

export function nativeUsdRateMaxAgeSec(): number {
  const raw = process.env.NATIVE_USD_RATE_MAX_AGE_SEC;
  if (raw === undefined || raw === "") return 7200;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 7200;
}

function fallbackRateFromEnv(chainId: number): string | undefined {
  const key = `NATIVE_USD_RATE_FALLBACK_${chainId}`;
  const raw = process.env[key];
  if (raw === undefined || raw === "") return undefined;
  const t = raw.trim();
  return /^\d+(\.\d+)?$/.test(t) ? t : undefined;
}

/** Distinct chain IDs for active positions with auto-rebalance enabled. */
export async function collectChainIdsForRateRefresh(db: Db): Promise<number[]> {
  const rows = await db
    .select({ chainId: positions.chainId, automation: positions.automation })
    .from(positions)
    .where(eq(positions.status, "active"));

  const set = new Set<number>();
  for (const row of rows) {
    const auto = parseAutoRebalanceSettings(row.automation);
    if (auto.enabled) set.add(row.chainId);
  }
  return [...set];
}

export async function refreshNativeUsdRates(
  db: Db,
  env: Env,
  chainIds: number[],
): Promise<void> {
  const now = new Date();
  for (const chainId of chainIds) {
    let usdPerNative: string | undefined;
    let nativeSymbol: string | undefined;
    let source: NativeUsdQuoteSource | undefined;

    try {
      const fromPool = await readUniswapUsdPerNative(db, env, chainId);
      if (fromPool) {
        usdPerNative = fromPool.usdPerNative;
        nativeSymbol = fromPool.nativeSymbol;
        source = fromPool.source;
      }
    } catch {
      /* keep stale row */
    }

    if (!usdPerNative) {
      const fb = fallbackRateFromEnv(chainId);
      if (fb) {
        usdPerNative = fb;
        nativeSymbol = getNativeUsdQuoteConfig(chainId)?.nativeSymbol ?? "NATIVE";
        source = "fallback";
      }
    }

    if (!usdPerNative || !nativeSymbol || !source) continue;

    await db
      .insert(nativeUsdRates)
      .values({
        chainId,
        nativeSymbol,
        usdPerNative,
        source,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: nativeUsdRates.chainId,
        set: {
          nativeSymbol,
          usdPerNative,
          source,
          updatedAt: now,
        },
      });
  }
}

export type NativeUsdRateRow = {
  chainId: number;
  nativeSymbol: string;
  usdPerNative: string;
  source: string;
  updatedAt: Date;
};

export class NativeUsdRateUnavailableError extends Error {
  readonly code = "native_usd_rate_unavailable" as const;
  constructor(chainId: number) {
    super(`native_usd_rate_unavailable:${chainId}`);
  }
}

export class NativeUsdRateStaleError extends Error {
  readonly code = "native_usd_rate_stale" as const;
  constructor(chainId: number) {
    super(`native_usd_rate_stale:${chainId}`);
  }
}

export async function getNativeUsdRate(db: Db, chainId: number): Promise<NativeUsdRateRow> {
  const [row] = await db
    .select()
    .from(nativeUsdRates)
    .where(eq(nativeUsdRates.chainId, chainId))
    .limit(1);
  if (!row) throw new NativeUsdRateUnavailableError(chainId);

  const ageMs = Date.now() - row.updatedAt.getTime();
  if (ageMs > nativeUsdRateMaxAgeSec() * 1000) {
    throw new NativeUsdRateStaleError(chainId);
  }

  return {
    chainId: row.chainId,
    nativeSymbol: row.nativeSymbol,
    usdPerNative: String(row.usdPerNative),
    source: row.source,
    updatedAt: row.updatedAt,
  };
}
