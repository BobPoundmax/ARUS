import test from "node:test";
import assert from "node:assert/strict";
import {
  getBillingPausedUserIdSet,
  refreshBillingCreditPaused,
} from "../src/billing/creditPause.ts";
import { createTickMemoryDb } from "./tickMemoryDb.ts";

const UID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

test("getBillingPausedUserIdSet returns paused users only", async () => {
  const db = createTickMemoryDb({
    positions: [],
    jobs: [],
    profiles: [
      { userId: UID, billingCreditPaused: true },
      { userId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", billingCreditPaused: false },
    ],
  });
  const paused = await getBillingPausedUserIdSet(db, [UID, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"]);
  assert.equal(paused.size, 1);
  assert.ok(paused.has(UID));
});

test("refreshBillingCreditPaused sets pause when balance zero", async () => {
  const db = createTickMemoryDb({
    positions: [],
    jobs: [],
    profiles: [{ userId: UID, billingCreditPaused: false }],
    usdCreditBalance: "0",
  });
  const r = await refreshBillingCreditPaused(db, UID);
  assert.equal(r.paused, true);
  assert.equal(r.becamePaused, true);
  assert.equal(r.becameActive, false);
});
