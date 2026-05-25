import test from "node:test";
import assert from "node:assert/strict";
import {
  flattenChainHistoryForUser,
  groupChainHistoryForAdmin,
} from "../src/services/rebalance/chainHistoryService.js";

const sampleRows = [
  {
    id: "p1",
    userId: "u1",
    chainId: 8453,
    label: "Test",
    nftTokenId: "1",
    status: "active",
    automation: {
      positionChain: {
        chainStartedAt: "2025-01-01T00:00:00.000Z",
        chainStartUsd: { num: "11447", den: "100" },
        chainFeesCollectedUsd: { num: "0", den: "1" },
        segments: [
          {
            nftTokenId: "100",
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: "2025-01-02T00:00:00.000Z",
            startUsd: { num: "11447", den: "100" },
            endUsd: { num: "11000", den: "100" },
            feesEarnedUsd: { num: "175", den: "100" },
            valueChangePctAtClose: -3.9,
            ilPctAtClose: null,
            feeReturnPct: 1.5,
            feeApr: 109,
            closeReason: "rebalance",
          },
        ],
      },
      syncSnapshot: { token0: "0xa", token1: "0xb", fee: 500 },
    },
  },
] as Parameters<typeof flattenChainHistoryForUser>[0];

test("flattenChainHistoryForUser serializes usd rationals without BigInt throw", () => {
  const out = flattenChainHistoryForUser(sampleRows);
  assert.equal(out.length, 1);
  assert.ok(out[0]!.startUsd);
  assert.ok(out[0]!.endUsd);
  assert.ok(out[0]!.feesEarnedUsd);
  assert.equal(out[0]!.endUsd, '{"num":"110","den":"1"}');
  assert.equal(out[0]!.feesEarnedUsd, '{"num":"7","den":"4"}');
  assert.equal(out[0]!.valueChangePctAtClose, -3.9);
});

test("groupChainHistoryForAdmin groups segments by position with chain summary", () => {
  const out = groupChainHistoryForAdmin(sampleRows);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.positionId, "p1");
  assert.equal(out[0]!.chainStartedAt, "2025-01-01T00:00:00.000Z");
  assert.ok(out[0]!.chainStartUsd);
  assert.equal(out[0]!.hasActiveSegment, false);
  assert.equal(out[0]!.segments.length, 1);
  assert.equal(out[0]!.segments[0]!.valueChangePctAtClose, -3.9);
});
