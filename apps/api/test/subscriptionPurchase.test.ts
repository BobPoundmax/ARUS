import test from "node:test";
import assert from "node:assert/strict";
import {
  getEffectiveSubscription,
  subscriptionApiPayload,
} from "../src/billing/subscription.ts";

test("getEffectiveSubscription returns free when paid tier expired", () => {
  const past = new Date("2020-01-01T00:00:00.000Z");
  const effective = getEffectiveSubscription(
    {
      subscriptionTier: "club",
      subscriptionExpiresAt: past,
      subscriptionAutoRenew: true,
      subscriptionLastPaidUsd: "1",
    },
    new Date("2025-01-01T00:00:00.000Z"),
  );
  assert.equal(effective.tier, "free");
  assert.equal(effective.isActivePaid, false);
  assert.equal(effective.feeBps, "1000");
  assert.equal(effective.maxSlots, 1);
});

test("getEffectiveSubscription returns active club with fee and slots", () => {
  const future = new Date("2030-01-01T00:00:00.000Z");
  const effective = getEffectiveSubscription(
    {
      subscriptionTier: "club",
      subscriptionExpiresAt: future,
      subscriptionAutoRenew: true,
      subscriptionLastPaidUsd: "1",
    },
    new Date("2025-01-01T00:00:00.000Z"),
  );
  assert.equal(effective.tier, "club");
  assert.equal(effective.feeBps, "200");
  assert.equal(effective.maxSlots, 5);
  assert.equal(effective.isActivePaid, true);
});

test("subscriptionApiPayload includes plan catalog", () => {
  const payload = subscriptionApiPayload(
    getEffectiveSubscription(
      {
        subscriptionTier: "free",
        subscriptionExpiresAt: null,
        subscriptionAutoRenew: false,
        subscriptionLastPaidUsd: null,
      },
      new Date(),
    ),
    { slotsUsed: 1 },
  );
  const plans = payload.plans as Array<{ tier: string }>;
  assert.equal(plans.length, 3);
  assert.deepEqual(
    plans.map((p) => p.tier),
    ["free", "club", "unlimited"],
  );
  assert.equal(payload.slotsUsed, 1);
  assert.equal(payload.feePercent, "10");
});

test("subscriptionApiPayload feePercent for club tier", () => {
  const payload = subscriptionApiPayload(
    getEffectiveSubscription(
      {
        subscriptionTier: "club",
        subscriptionExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
        subscriptionAutoRenew: true,
        subscriptionLastPaidUsd: "1",
      },
      new Date("2025-01-01T00:00:00.000Z"),
    ),
    { slotsUsed: 2 },
  );
  assert.equal(payload.feePercent, "2");
  assert.equal(payload.slotsUsed, 2);
  assert.equal(payload.maxSlots, 5);
});
