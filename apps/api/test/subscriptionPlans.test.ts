import test from "node:test";
import assert from "node:assert/strict";
import { isDowngrade, isSlotLimitExceeded, proratedRefundUsd, tierRank } from "@arus/domain";

test("tierRank validates upgrade path", () => {
  assert.ok(tierRank("club") > tierRank("free"));
  assert.ok(tierRank("unlimited") > tierRank("club"));
});

test("isDowngrade validates schedule targets", () => {
  assert.equal(isDowngrade("unlimited", "club"), true);
  assert.equal(isDowngrade("club", "free"), true);
  assert.equal(isDowngrade("club", "unlimited"), false);
});

test("isSlotLimitExceeded for free tier allows one slot", () => {
  assert.equal(isSlotLimitExceeded(0, "free"), false);
  assert.equal(isSlotLimitExceeded(1, "free"), true);
});

test("proratedRefundUsd at half period", () => {
  const now = new Date("2025-01-01T00:00:00.000Z");
  const expiresAt = new Date("2025-01-16T00:00:00.000Z");
  const refund = proratedRefundUsd("10", expiresAt, now);
  assert.ok(refund > 4.8 && refund < 5.2);
});
