import test from "node:test";
import assert from "node:assert/strict";
import {
  markAutomationAfterNftTrackingDrift,
  shouldNotifyNftTrackingDrift,
} from "../src/services/rebalance/positionNftTracking.ts";
import { shouldIncludePositionInList } from "../src/services/rebalance/rebalanceRecovery.ts";

test("markAutomationAfterNftTrackingDrift disables auto-rebalance", () => {
  const out = markAutomationAfterNftTrackingDrift({
    autoRebalance: { enabled: true, bufferTicks: 10 },
    recoveryPending: true,
    rebalanceInFlight: true,
  });
  const ar = out.autoRebalance as { enabled: boolean };
  assert.equal(ar.enabled, false);
  assert.equal(out.recoveryPending, undefined);
  assert.equal(out.rebalanceInFlight, undefined);
  assert.equal(out.nftTrackingDriftReason, "tracked_nft_empty_no_relink");
});

test("shouldIncludePositionInList keeps active rows even with zero snapshot", () => {
  const automation = {
    autoRebalance: { enabled: false },
    syncSnapshot: {
      liquidity: "0",
      tokensOwed0: "0",
      tokensOwed1: "0",
      uncollectedFees0: "0",
      uncollectedFees1: "0",
    },
  };
  assert.equal(shouldIncludePositionInList(automation, "active"), true);
});

test("shouldNotifyNftTrackingDrift is once per drift episode", () => {
  assert.equal(shouldNotifyNftTrackingDrift({}), true);
  assert.equal(shouldNotifyNftTrackingDrift({ nftTrackingDriftNotifiedAt: "t" }), false);
});
