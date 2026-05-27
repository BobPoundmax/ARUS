import test from "node:test";
import assert from "node:assert/strict";
import {
  getEffectiveSubscription,
  subscriptionApiPayload,
} from "../src/billing/subscription.ts";

const future = new Date("2030-01-01T00:00:00.000Z");
const now = new Date("2025-01-01T00:00:00.000Z");

test("getEffectiveSubscription returns free when paid tier expired", () => {
  const past = new Date("2020-01-01T00:00:00.000Z");
  const effective = getEffectiveSubscription(
    {
      subscriptionTier: "club",
      subscriptionExpiresAt: past,
      subscriptionAutoRenew: true,
      subscriptionLastPaidUsd: "1",
      subscriptionRenewalTier: "club",
    },
    new Date("2025-01-01T00:00:00.000Z"),
  );
  assert.equal(effective.tier, "free");
  assert.equal(effective.isActivePaid, false);
  assert.equal(effective.renewalTier, null);
  assert.equal(effective.scheduledChange, false);
  assert.equal(effective.feeBps, "1000");
  assert.equal(effective.maxSlots, 1);
});

test("getEffectiveSubscription returns active club with fee and slots", () => {
  const effective = getEffectiveSubscription(
    {
      subscriptionTier: "club",
      subscriptionExpiresAt: future,
      subscriptionAutoRenew: true,
      subscriptionLastPaidUsd: "1",
      subscriptionRenewalTier: "club",
    },
    now,
  );
  assert.equal(effective.tier, "club");
  assert.equal(effective.feeBps, "200");
  assert.equal(effective.maxSlots, 5);
  assert.equal(effective.isActivePaid, true);
  assert.equal(effective.scheduledChange, false);
});

test("getEffectiveSubscription detects scheduled downgrade", () => {
  const effective = getEffectiveSubscription(
    {
      subscriptionTier: "unlimited",
      subscriptionExpiresAt: future,
      subscriptionAutoRenew: true,
      subscriptionLastPaidUsd: "10",
      subscriptionRenewalTier: "club",
    },
    now,
  );
  assert.equal(effective.tier, "unlimited");
  assert.equal(effective.storedTier, "unlimited");
  assert.equal(effective.renewalTier, "club");
  assert.equal(effective.scheduledChange, true);
  assert.equal(effective.maxSlots, null);
});

test("subscriptionApiPayload includes plan catalog and schedule fields", () => {
  const payload = subscriptionApiPayload(
    getEffectiveSubscription(
      {
        subscriptionTier: "free",
        subscriptionExpiresAt: null,
        subscriptionAutoRenew: false,
        subscriptionLastPaidUsd: null,
        subscriptionRenewalTier: null,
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
  assert.equal(payload.renewalTier, null);
  assert.equal(payload.scheduledChange, false);
});

test("subscriptionApiPayload feePercent for club tier", () => {
  const payload = subscriptionApiPayload(
    getEffectiveSubscription(
      {
        subscriptionTier: "club",
        subscriptionExpiresAt: future,
        subscriptionAutoRenew: true,
        subscriptionLastPaidUsd: "1",
        subscriptionRenewalTier: null,
      },
      now,
    ),
    { slotsUsed: 2 },
  );
  assert.equal(payload.feePercent, "2");
  assert.equal(payload.slotsUsed, 2);
  assert.equal(payload.maxSlots, 5);
});

test("subscriptionApiPayload exposes scheduled renewal tier", () => {
  const payload = subscriptionApiPayload(
    getEffectiveSubscription(
      {
        subscriptionTier: "unlimited",
        subscriptionExpiresAt: future,
        subscriptionAutoRenew: true,
        subscriptionLastPaidUsd: "10",
        subscriptionRenewalTier: "free",
      },
      now,
    ),
    { slotsUsed: 0 },
  );
  assert.equal(payload.renewalTier, "free");
  assert.equal(payload.scheduledChange, true);
  assert.equal(payload.autoRenew, true);
});
