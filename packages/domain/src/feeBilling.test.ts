import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLATFORM_FEE_BPS,
  parseFeeBillingSnapshot,
  platformFeeUsd,
  resetFeeBillingWatermark,
  serializeFeeBillingSnapshot,
  shouldTreatAsExternalCollect,
} from "./feeBilling.js";
import { simplifyRational as sr } from "./positionPerformance.js";

describe("feeBilling", () => {
  it("computes 1% platform fee", () => {
    const basis = { num: 100n, den: 1n };
    const fee = platformFeeUsd(basis, DEFAULT_PLATFORM_FEE_BPS);
    expect(fee.num).toBe(1n);
    expect(fee.den).toBe(1n);
  });

  it("returns zero fee for zero basis", () => {
    const fee = platformFeeUsd({ num: 0n, den: 1n });
    expect(fee.num).toBe(0n);
  });

  it("detects external collect on material drop", () => {
    const prev = sr({ num: 100n, den: 1n });
    const next = sr({ num: 40n, den: 1n });
    expect(shouldTreatAsExternalCollect(prev, next)).toBe(true);
  });

  it("ignores tiny fee drops", () => {
    const prev = sr({ num: 1000n, den: 1n });
    const next = sr({ num: 999n, den: 1n });
    expect(shouldTreatAsExternalCollect(prev, next)).toBe(false);
  });

  it("parses and serializes fee billing snapshot", () => {
    const raw = serializeFeeBillingSnapshot({
      lastUncollectedUsd: sr({ num: 50n, den: 1n }),
      lastSyncedAt: "2025-01-01T00:00:00.000Z",
    });
    const parsed = parseFeeBillingSnapshot(raw);
    expect(parsed?.lastUncollectedUsd?.num).toBe(50n);
    expect(parsed?.lastSyncedAt).toBe("2025-01-01T00:00:00.000Z");
  });

  it("reset watermark clears last uncollected", () => {
    const s = resetFeeBillingWatermark("2025-01-02T00:00:00.000Z");
    expect(s.lastUncollectedUsd).toBeNull();
    expect(s.lastSyncedAt).toBe("2025-01-02T00:00:00.000Z");
  });
});
