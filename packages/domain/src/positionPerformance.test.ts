import { describe, expect, it } from "vitest";
import {
  addUsd,
  annualizeFeePct,
  buildBaselineFromSync,
  computePerformanceMetrics,
  daysBetween,
  initialChain,
  initialLedger,
  pctFromUsdDelta,
  simplifyRational,
  syncAmountsFromRecord,
  updateFeeLedger,
  zeroUsd,
} from "./positionPerformance.js";

const Q96 = 1n << 96n;

const meta = { symbol0: "WETH", symbol1: "USDC", dec0: 18, dec1: 6 };

describe("positionPerformance", () => {
  it("computes zero IL when principal matches HODL at same price", () => {
    const sqrtPriceX96 = Q96;
    const sync = {
      amount0: 1_000_000_000_000_000_000n,
      amount1: 2_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const baseline = buildBaselineFromSync(
      sync,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain: null,
      sync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.hasUsd).toBe(true);
    expect(m.ilPct).toBe(0);
    expect(m.principalGrowthPct).toBe(0);
  });

  it("computes zero principal growth when volume matches chain start", () => {
    const sqrtPriceX96 = Q96;
    const sync = {
      amount0: 1_000_000_000_000_000_000n,
      amount1: 2_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const baseline = buildBaselineFromSync(
      sync,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const chain = initialChain("100", baseline.usd, "2025-01-01T00:00:00.000Z");
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain,
      sync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.principalGrowthPct).toBe(0);
  });

  it("computes positive principal growth vs chain start", () => {
    const sqrtPriceX96 = Q96;
    const entrySync = {
      amount0: 1_000_000_000_000_000_000n,
      amount1: 2_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const grownSync = {
      ...entrySync,
      amount0: (entrySync.amount0 * 105n) / 100n,
      amount1: (entrySync.amount1 * 105n) / 100n,
    };
    const baseline = buildBaselineFromSync(
      entrySync,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const chain = initialChain("100", baseline.usd, "2025-01-01T00:00:00.000Z");
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain,
      sync: grownSync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.principalGrowthPct).toBeCloseTo(5, 1);
  });

  it("computes negative principal growth vs chain start", () => {
    const sqrtPriceX96 = Q96;
    const entrySync = {
      amount0: 1_000_000_000_000_000_000n,
      amount1: 2_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const shrunkSync = {
      ...entrySync,
      amount0: (entrySync.amount0 * 95n) / 100n,
      amount1: (entrySync.amount1 * 95n) / 100n,
    };
    const baseline = buildBaselineFromSync(
      entrySync,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const chain = initialChain("100", baseline.usd, "2025-01-01T00:00:00.000Z");
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain,
      sync: shrunkSync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.principalGrowthPct).toBeCloseTo(-5, 1);
  });

  it("keeps principal growth separate from fee return", () => {
    const sqrtPriceX96 = Q96;
    const entrySync = {
      amount0: 1_000_000_000_000_000_000n,
      amount1: 2_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const currentSync = {
      ...entrySync,
      amount0: (entrySync.amount0 * 1003n) / 1000n,
      amount1: (entrySync.amount1 * 1003n) / 1000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 20_000n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
    };
    const baseline = buildBaselineFromSync(
      entrySync,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const chain = initialChain("5140256", baseline.usd, "2025-01-01T00:00:00.000Z");
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain,
      sync: currentSync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.principalGrowthPct).toBeCloseTo(0.3, 0);
    expect(m.feePct).not.toBeNull();
    expect(m.feePct).not.toBe(m.principalGrowthPct);
  });

  it("annualizes fee percent by days held", () => {
    expect(annualizeFeePct(10, 365)).toBeCloseTo(10, 5);
    expect(annualizeFeePct(10, 182.5)).toBeCloseTo(20, 5);
  });

  it("accumulates fee ledger on material uncollected drop", () => {
    const a = simplifyRational({ num: 100n, den: 1n });
    const b = simplifyRational({ num: 40n, den: 1n });
    const ledger = updateFeeLedger(
      { feesCollectedUsd: zeroUsd(), lastUncollectedUsd: a, lastSyncedAt: null },
      b,
      "2025-01-02T00:00:00.000Z",
    );
    expect(ledger.feesCollectedUsd.num).toBe(60n);
    expect(ledger.feesCollectedUsd.den).toBe(1n);
  });

  it("ignores principal-scale uncollected spikes then collects true fees", () => {
    const small = simplifyRational({ num: 46n, den: 100n });
    const principalScale = simplifyRational({ num: 10547n, den: 100n });
    const zero = zeroUsd();

    const afterSpike = updateFeeLedger(
      { feesCollectedUsd: zeroUsd(), lastUncollectedUsd: small, lastSyncedAt: null },
      principalScale,
      "2025-01-02T01:00:00.000Z",
    );
    expect(afterSpike.lastUncollectedUsd?.num).toBe(small.num);
    expect(afterSpike.feesCollectedUsd.num).toBe(0n);

    const afterCollect = updateFeeLedger(afterSpike, zero, "2025-01-02T02:00:00.000Z");
    expect(afterCollect.feesCollectedUsd.num * 100n).toBe(
      afterCollect.feesCollectedUsd.den * 46n,
    );
  });

  it("parses sync snapshot amounts", () => {
    const sync = syncAmountsFromRecord({
      amount0: "1000",
      amount1: "2000",
      sqrtPriceX96: Q96.toString(),
    });
    expect(sync.amount0).toBe(1000n);
    expect(sync.sqrtPriceX96).toBe(Q96);
  });

  it("computes pct from usd delta", () => {
    const base = { num: 200n, den: 1n };
    const delta = { num: 10n, den: 1n };
    expect(pctFromUsdDelta(delta, base)).toBe(5);
  });

  it("daysBetween is at least a fraction of a day", () => {
    expect(daysBetween("2025-01-01T00:00:00.000Z", "2025-01-01T12:00:00.000Z")).toBeGreaterThan(0);
  });

  it("uses closeSyncSnapshot for active segment value change when sync is empty", () => {
    const sqrtPriceX96 = Q96;
    const closeSyncRecord = {
      amount0: 2_000_000_000_000_000_000n,
      amount1: 4_000_000n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const emptySync = {
      amount0: 0n,
      amount1: 0n,
      uncollectedFees0: 0n,
      uncollectedFees1: 0n,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
      sqrtPriceX96,
    };
    const baseline = buildBaselineFromSync(
      closeSyncRecord,
      { token0: "0xa", token1: "0xb" },
      meta,
      "2025-01-01T00:00:00.000Z",
    );
    const chain = initialChain("100", baseline.usd, "2025-01-01T00:00:00.000Z");
    chain.segments[0] = {
      ...chain.segments[0]!,
      closeSyncSnapshot: {
        amount0: closeSyncRecord.amount0.toString(),
        amount1: closeSyncRecord.amount1.toString(),
        sqrtPriceX96: sqrtPriceX96.toString(),
        uncollectedFees0: "0",
        uncollectedFees1: "0",
        tokensOwed0: "0",
        tokensOwed1: "0",
      },
    };
    const m = computePerformanceMetrics({
      baseline,
      ledger: initialLedger(),
      chain,
      sync: emptySync,
      meta,
      nowIso: "2025-01-02T00:00:00.000Z",
    });
    expect(m.activeSegmentValueChangePct).toBe(0);
  });

  it("adds usd rationals", () => {
    const sum = addUsd({ num: 1n, den: 2n }, { num: 1n, den: 2n });
    expect(sum.num).toBe(1n);
    expect(sum.den).toBe(1n);
  });
});
