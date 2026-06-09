import test from "node:test";
import assert from "node:assert/strict";
import {
  finalizeAutomationAfterSuccessfulNftRelink,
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

test("finalizeAutomationAfterSuccessfulNftRelink clears recovery and in-flight flags", () => {
  const out = finalizeAutomationAfterSuccessfulNftRelink({
    recoveryPending: true,
    rebalanceInFlight: true,
    recoveryTailAttempts: 2,
    nftTrackingDriftAt: "2026-06-01T00:00:00.000Z",
    autoRebalance: { enabled: true, bufferTicks: 10 },
  });
  assert.equal(out.recoveryPending, undefined);
  assert.equal(out.rebalanceInFlight, undefined);
  assert.equal(out.recoveryTailAttempts, undefined);
  assert.equal(out.nftTrackingDriftAt, undefined);
  const ar = out.autoRebalance as { enabled: boolean };
  assert.equal(ar.enabled, true);
});
