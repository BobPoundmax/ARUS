import { describe, expect, it } from "vitest";
import {
  comparePositionVolume,
  isDowngrade,
  isSlotLimitExceeded,
  priceUsdForRenewalTier,
  proratedRefundUsd,
  remainingSubscriptionDays,
  tierRank,
} from "./subscriptionPlans.js";
import { simplifyRational as sr } from "./positionPerformance.js";

describe("subscriptionPlans", () => {
  it("tierRank orders free < club < unlimited", () => {
    expect(tierRank("free")).toBeLessThan(tierRank("club"));
    expect(tierRank("club")).toBeLessThan(tierRank("unlimited"));
  });

  it("isDowngrade detects lower target tiers", () => {
    expect(isDowngrade("unlimited", "club")).toBe(true);
    expect(isDowngrade("unlimited", "free")).toBe(true);
    expect(isDowngrade("club", "free")).toBe(true);
    expect(isDowngrade("club", "unlimited")).toBe(false);
    expect(isDowngrade("free", "club")).toBe(false);
  });

  it("priceUsdForRenewalTier returns zero for free", () => {
    expect(priceUsdForRenewalTier("free")).toBe("0");
    expect(priceUsdForRenewalTier("club")).toBe("1");
  });

  it("isSlotLimitExceeded respects tier caps", () => {
    expect(isSlotLimitExceeded(0, "free")).toBe(false);
    expect(isSlotLimitExceeded(1, "free")).toBe(true);
    expect(isSlotLimitExceeded(5, "club")).toBe(true);
    expect(isSlotLimitExceeded(100, "unlimited")).toBe(false);
  });

  it("proratedRefundUsd scales by remaining days", () => {
    const now = new Date("2025-01-01T00:00:00.000Z");
    const expiresAt = new Date("2025-01-16T12:00:00.000Z");
    expect(remainingSubscriptionDays(expiresAt, now)).toBe(16);
    const refund = proratedRefundUsd("10", expiresAt, now);
    expect(refund).toBeCloseTo((16 / 31) * 10, 6);
  });

  it("proratedRefundUsd returns zero when expired", () => {
    const now = new Date("2025-02-01T00:00:00.000Z");
    const expiresAt = new Date("2025-01-15T00:00:00.000Z");
    expect(proratedRefundUsd("10", expiresAt, now)).toBe(0);
  });

  it("comparePositionVolume sorts by USD desc then nftTokenId", () => {
    const big = sr({ num: 100n, den: 1n });
    const small = sr({ num: 10n, den: 1n });
    expect(comparePositionVolume(big, small, "1", "2")).toBeLessThan(0);
    expect(comparePositionVolume(small, big, "1", "2")).toBeGreaterThan(0);
    expect(comparePositionVolume(big, big, "5", "10")).toBeGreaterThan(0);
    expect(comparePositionVolume(big, big, "10", "5")).toBeLessThan(0);
  });
});
