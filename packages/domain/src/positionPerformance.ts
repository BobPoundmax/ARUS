import { resolveStableSide, stablecoinHumanEquivalent, type StableSide } from "./positionStableUsd.js";

/** USD amount as an exact rational (human stablecoin units). */
export type UsdRational = { num: bigint; den: bigint };

export type PerformanceBaseline = {
  capturedAt: string;
  usd: UsdRational | null;
  amount0: string;
  amount1: string;
  sqrtPriceX96: string;
  token0: string;
  token1: string;
};

export type PerformanceLedger = {
  feesCollectedUsd: UsdRational;
  lastUncollectedUsd: UsdRational | null;
  lastSyncedAt: string | null;
};

export type PositionChainSegment = {
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  startUsd: UsdRational | null;
  endUsd: UsdRational | null;
  feesEarnedUsd: UsdRational | null;
  ilPctAtClose: number | null;
  valueChangePctAtClose: number | null;
  /** Liquidity-only change at close (mirrors valueChangePctAtClose when set). */
  principalChangePctAtClose?: number | null;
  /** Total balance change including fees earned during the segment. */
  netBalanceChangePctAtClose?: number | null;
  /** Frozen on-chain snapshot captured before rebalance exit txs. */
  closeSyncSnapshot: Record<string, unknown> | null;
  feeReturnPct: number | null;
  feeApr: number | null;
  closeReason: "rebalance" | "manual_rebalance" | "closed" | "recovery_abandoned" | null;
  /** Set when user hides this segment from their chain history UI. */
  hiddenByUserAt?: string | null;
};

export type PositionChain = {
  chainStartedAt: string;
  chainStartUsd: UsdRational | null;
  chainFeesCollectedUsd: UsdRational;
  segments: PositionChainSegment[];
};

export type SyncAmountsInput = {
  amount0: bigint;
  amount1: bigint;
  uncollectedFees0: bigint;
  uncollectedFees1: bigint;
  tokensOwed0: bigint;
  tokensOwed1: bigint;
  sqrtPriceX96: bigint;
};

export type TokenMeta = {
  symbol0: string | null;
  symbol1: string | null;
  dec0: number;
  dec1: number;
};

export type ComputedPerformance = {
  hasUsd: boolean;
  ilPct: number | null;
  /** Liquidity-only change vs chain start (excludes uncollected fees). */
  principalGrowthPct: number | null;
  /** Live principal change vs active segment start (excludes uncollected fees). */
  activeSegmentValueChangePct: number | null;
  feePct: number | null;
  feeApr: number | null;
  chainFeeApr: number | null;
  segmentCount: number;
};

export function parseUsdRational(raw: unknown): UsdRational | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as { num?: unknown; den?: unknown };
  try {
    const num = BigInt(String(o.num ?? ""));
    const den = BigInt(String(o.den ?? ""));
    if (den === 0n) return null;
    return simplifyRational({ num, den });
  } catch {
    return null;
  }
}

export function serializeUsdRational(r: UsdRational): { num: string; den: string } {
  return { num: r.num.toString(), den: r.den.toString() };
}

export function simplifyRational(r: UsdRational): UsdRational {
  if (r.den < 0n) return simplifyRational({ num: -r.num, den: -r.den });
  if (r.num === 0n) return { num: 0n, den: 1n };
  const g = gcd(absBig(r.num), r.den);
  return { num: r.num / g, den: r.den / g };
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x;
}

function absBig(n: bigint): bigint {
  return n < 0n ? -n : n;
}

export function usdRationalToNumber(r: UsdRational | null): number | null {
  if (!r || r.den === 0n) return null;
  const v = Number(r.num) / Number(r.den);
  return Number.isFinite(v) ? v : null;
}

export function addUsd(a: UsdRational, b: UsdRational): UsdRational {
  return simplifyRational({ num: a.num * b.den + b.num * a.den, den: a.den * b.den });
}

export function subUsd(a: UsdRational, b: UsdRational): UsdRational {
  return simplifyRational({ num: a.num * b.den - b.num * a.den, den: a.den * b.den });
}

const ZERO_USD: UsdRational = { num: 0n, den: 1n };

export function zeroUsd(): UsdRational {
  return ZERO_USD;
}

function resolveSide(meta: TokenMeta): StableSide | null {
  return resolveStableSide(meta.symbol0, meta.symbol1);
}

export function principalUsdFromSync(
  sync: SyncAmountsInput,
  meta: TokenMeta,
): UsdRational | null {
  const side = resolveSide(meta);
  if (!side || sync.sqrtPriceX96 <= 0n) return null;
  return stablecoinHumanEquivalent(
    sync.amount0,
    sync.amount1,
    meta.dec0,
    meta.dec1,
    sync.sqrtPriceX96,
    side,
  );
}

export function feesUncollectedUsdFromSync(
  sync: SyncAmountsInput,
  meta: TokenMeta,
): UsdRational | null {
  const side = resolveSide(meta);
  if (!side || sync.sqrtPriceX96 <= 0n) return null;
  const fee0 = sync.uncollectedFees0 > 0n ? sync.uncollectedFees0 : sync.tokensOwed0;
  const fee1 = sync.uncollectedFees1 > 0n ? sync.uncollectedFees1 : sync.tokensOwed1;
  return stablecoinHumanEquivalent(
    fee0,
    fee1,
    meta.dec0,
    meta.dec1,
    sync.sqrtPriceX96,
    side,
  );
}

export function hodlUsdFromBaseline(
  baseline: PerformanceBaseline,
  meta: TokenMeta,
  currentSqrtPriceX96: bigint,
): UsdRational | null {
  const side = resolveSide(meta);
  if (!side || currentSqrtPriceX96 <= 0n) return null;
  try {
    return stablecoinHumanEquivalent(
      BigInt(baseline.amount0),
      BigInt(baseline.amount1),
      meta.dec0,
      meta.dec1,
      currentSqrtPriceX96,
      side,
    );
  } catch {
    return null;
  }
}

export function pctFromUsdDelta(delta: UsdRational, base: UsdRational): number | null {
  const baseN = usdRationalToNumber(base);
  const deltaN = usdRationalToNumber(delta);
  if (baseN === null || deltaN === null || baseN <= 0) return null;
  return (deltaN / baseN) * 100;
}

export function annualizeFeePct(feePct: number, daysHeld: number): number | null {
  if (!Number.isFinite(feePct) || daysHeld <= 0) return null;
  return feePct * (365 / Math.max(daysHeld, 1));
}

export function daysBetween(isoStart: string, isoEnd: string): number {
  const a = Date.parse(isoStart);
  const b = Date.parse(isoEnd);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max((b - a) / 86_400_000, 1 / 24);
}

/** Drop threshold: ignore fee decreases smaller than this fraction of last uncollected. */
const FEE_DROP_FRACTION_BPS = 100n; // 1%

/** Ignore uncollected spikes above this multiple of the prior watermark (principal after exit). */
const FEE_SPIKE_MULTIPLIER = 3n;

export function updateFeeLedger(
  ledger: PerformanceLedger,
  newUncollected: UsdRational | null,
  syncedAt: string,
): PerformanceLedger {
  if (!newUncollected) {
    return { ...ledger, lastSyncedAt: syncedAt };
  }
  const last = ledger.lastUncollectedUsd;
  if (last) {
    const cmp = compareUsd(newUncollected, last);
    if (cmp > 0) {
      const spikeThreshold = scaleUsd(last, FEE_SPIKE_MULTIPLIER, 1n);
      if (compareUsd(newUncollected, spikeThreshold) > 0) {
        return { ...ledger, lastSyncedAt: syncedAt };
      }
    }
    if (cmp < 0) {
      const drop = subUsd(last, newUncollected);
      if (compareUsd(drop, last) > 0) {
        return { ...ledger, lastSyncedAt: syncedAt };
      }
      const threshold = scaleUsd(last, FEE_DROP_FRACTION_BPS, 10_000n);
      if (compareUsd(drop, threshold) >= 0) {
        return {
          feesCollectedUsd: addUsd(ledger.feesCollectedUsd, drop),
          lastUncollectedUsd: newUncollected,
          lastSyncedAt: syncedAt,
        };
      }
    }
  }
  return {
    ...ledger,
    lastUncollectedUsd: newUncollected,
    lastSyncedAt: syncedAt,
  };
}

function compareUsd(a: UsdRational, b: UsdRational): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function scaleUsd(v: UsdRational, num: bigint, den: bigint): UsdRational {
  return simplifyRational({ num: v.num * num, den: v.den * den });
}

export function syncAmountsFromRecord(sync: Record<string, unknown>): SyncAmountsInput {
  return {
    amount0: bigIntField(sync.amount0),
    amount1: bigIntField(sync.amount1),
    uncollectedFees0: bigIntField(sync.uncollectedFees0),
    uncollectedFees1: bigIntField(sync.uncollectedFees1),
    tokensOwed0: bigIntField(sync.tokensOwed0),
    tokensOwed1: bigIntField(sync.tokensOwed1),
    sqrtPriceX96: bigIntField(sync.sqrtPriceX96),
  };
}

function bigIntField(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && v.trim()) {
    try {
      return BigInt(v.trim());
    } catch {
      return 0n;
    }
  }
  return 0n;
}

export function computePerformanceMetrics(params: {
  baseline: PerformanceBaseline | null;
  ledger: PerformanceLedger | null;
  chain: PositionChain | null;
  sync: SyncAmountsInput;
  meta: TokenMeta;
  nowIso?: string;
}): ComputedPerformance {
  const { baseline, ledger, chain, sync, meta } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const segmentCount = chain?.segments.length ?? 0;

  const principal = principalUsdFromSync(sync, meta);
  const baselineUsd = baseline?.usd ?? null;
  const chainStartUsd = chain?.chainStartUsd ?? baselineUsd;

  if (!principal || !baselineUsd || !chainStartUsd) {
    return {
      hasUsd: false,
      ilPct: null,
      principalGrowthPct: null,
      activeSegmentValueChangePct: null,
      feePct: null,
      feeApr: null,
      chainFeeApr: null,
      segmentCount,
    };
  }

  const hodl = baseline ? hodlUsdFromBaseline(baseline, meta, sync.sqrtPriceX96) : null;
  const ilPct =
    hodl !== null ? pctFromUsdDelta(subUsd(principal, hodl), baselineUsd) : null;
  const principalGrowthPct = pctFromUsdDelta(subUsd(principal, chainStartUsd), chainStartUsd);

  const uncollected = feesUncollectedUsdFromSync(sync, meta);
  const ledgerCollected = ledger?.feesCollectedUsd ?? zeroUsd();
  const chainCollected = chain?.chainFeesCollectedUsd ?? zeroUsd();
  const totalFees =
    uncollected !== null
      ? addUsd(addUsd(chainCollected, ledgerCollected), uncollected)
      : addUsd(chainCollected, ledgerCollected);

  const feePct = pctFromUsdDelta(totalFees, chainStartUsd);
  const chainDays = chain
    ? daysBetween(chain.chainStartedAt, nowIso)
    : baseline
      ? daysBetween(baseline.capturedAt, nowIso)
      : 1;
  const feeApr = feePct !== null ? annualizeFeePct(feePct, chainDays) : null;

  let chainFeeApr: number | null = null;
  if (chain && segmentCount > 1) {
    chainFeeApr = feeApr;
  }

  const activeSegment = chain?.segments.find((s) => s.endedAt === null) ?? null;
  let activeSegmentValueChangePct: number | null = null;
  if (activeSegment?.startUsd != null) {
    if (activeSegment.valueChangePctAtClose !== null) {
      activeSegmentValueChangePct = activeSegment.valueChangePctAtClose;
    } else if (activeSegment.closeSyncSnapshot) {
      const closeSync = syncAmountsFromRecord(activeSegment.closeSyncSnapshot);
      const closePrincipal = principalUsdFromSync(closeSync, meta);
      const currentEmpty = sync.amount0 === 0n && sync.amount1 === 0n;
      const basis = currentEmpty && closePrincipal ? closePrincipal : principal;
      if (basis) {
        activeSegmentValueChangePct = pctFromUsdDelta(
          subUsd(basis, activeSegment.startUsd),
          activeSegment.startUsd,
        );
      }
    } else if (principal) {
      activeSegmentValueChangePct = pctFromUsdDelta(
        subUsd(principal, activeSegment.startUsd),
        activeSegment.startUsd,
      );
    }
  }

  return {
    hasUsd: true,
    ilPct,
    principalGrowthPct,
    activeSegmentValueChangePct,
    feePct,
    feeApr,
    chainFeeApr,
    segmentCount,
  };
}

export function buildBaselineFromSync(
  sync: SyncAmountsInput,
  syncRecord: Record<string, unknown>,
  meta: TokenMeta,
  capturedAt: string,
): PerformanceBaseline {
  return {
    capturedAt,
    usd: principalUsdFromSync(sync, meta),
    amount0: String(sync.amount0),
    amount1: String(sync.amount1),
    sqrtPriceX96: String(sync.sqrtPriceX96),
    token0: String(syncRecord.token0 ?? ""),
    token1: String(syncRecord.token1 ?? ""),
  };
}

export function initialLedger(): PerformanceLedger {
  return {
    feesCollectedUsd: zeroUsd(),
    lastUncollectedUsd: null,
    lastSyncedAt: null,
  };
}

export function initialChain(
  nftTokenId: string,
  startUsd: UsdRational | null,
  startedAt: string,
): PositionChain {
  return {
    chainStartedAt: startedAt,
    chainStartUsd: startUsd,
    chainFeesCollectedUsd: zeroUsd(),
    segments: [
      {
        nftTokenId,
        startedAt,
        endedAt: null,
        startUsd,
        endUsd: null,
        feesEarnedUsd: null,
        ilPctAtClose: null,
        valueChangePctAtClose: null,
        closeSyncSnapshot: null,
        feeReturnPct: null,
        feeApr: null,
        closeReason: null,
      },
    ],
  };
}
