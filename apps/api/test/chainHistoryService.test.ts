import test from "node:test";
import assert from "node:assert/strict";
import { flattenChainHistoryForUser } from "../src/services/rebalance/chainHistoryService.js";

test("flattenChainHistoryForUser serializes usd rationals without BigInt throw", () => {
  const rows = [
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

  const out = flattenChainHistoryForUser(rows);
  assert.equal(out.length, 1);
  assert.ok(out[0]!.startUsd);
  assert.ok(out[0]!.endUsd);
  assert.ok(out[0]!.feesEarnedUsd);
  assert.equal(out[0]!.endUsd, '{"num":"110","den":"1"}');
  assert.equal(out[0]!.feesEarnedUsd, '{"num":"7","den":"4"}');
});
