import test from "node:test";
import assert from "node:assert/strict";
import {
  filterDiscoverCloseCandidates,
} from "../src/services/uniswap/discoverRebalance.js";
import {
  isRebalanceInFlightAutomation,
  markRebalanceInFlight,
  clearRebalanceInFlight,
} from "../src/services/rebalance/rebalanceInFlight.js";
import { deleteClosedChainSegment } from "../src/services/rebalance/chainHistoryService.js";
import { parseChain } from "../src/services/positionPerformanceService.js";

test("filterDiscoverCloseCandidates skips in-flight rebalance rows", () => {
  const rows = [
    {
      id: "a",
      nftTokenId: "1",
      status: "active",
      automation: markRebalanceInFlight({}, "manual_rebalance"),
    },
    {
      id: "b",
      nftTokenId: "2",
      status: "active",
      automation: {},
    },
    {
      id: "c",
      nftTokenId: "3",
      status: "active",
      automation: {},
    },
  ];
  const owned = new Set<string>(["2"]);
  const inFlight = new Set<string>(["a"]);
  const toClose = filterDiscoverCloseCandidates(rows, owned, inFlight);
  assert.deepEqual(toClose, ["c"]);
});

test("markRebalanceInFlight and clearRebalanceInFlight", () => {
  const marked = markRebalanceInFlight({ foo: 1 }, "manual_rebalance");
  assert.equal(isRebalanceInFlightAutomation(marked), true);
  assert.equal(marked.pendingRebalanceCloseReason, "manual_rebalance");
  const cleared = clearRebalanceInFlight(marked);
  assert.equal(isRebalanceInFlightAutomation(cleared), false);
  assert.equal(cleared.pendingRebalanceCloseReason, undefined);
});

test("deleteClosedChainSegment archives closed segment only", () => {
  const automation = {
    positionChain: {
      chainStartedAt: "2025-01-01T00:00:00.000Z",
      chainStartUsd: { num: 100n, den: 1n },
      chainFeesCollectedUsd: { num: 0n, den: 1n },
      segments: [
        {
          nftTokenId: "1",
          startedAt: "2025-01-01T00:00:00.000Z",
          endedAt: "2025-02-01T00:00:00.000Z",
          closeReason: "manual_rebalance",
        },
        {
          nftTokenId: "2",
          startedAt: "2025-02-01T00:00:00.000Z",
          endedAt: null,
        },
      ],
    },
  };
  const { automation: next, deleted } = deleteClosedChainSegment(
    automation as Record<string, unknown>,
    0,
  );
  assert.equal(deleted, true);
  const chain = parseChain(next.positionChain);
  assert.equal(chain?.segments.length, 1);
  assert.equal(chain?.segments[0]?.nftTokenId, "2");
  assert.ok(Array.isArray(next.archivedChainSegments));
});

test("deleteClosedChainSegment rejects active segment", () => {
  const automation = {
    positionChain: {
      chainStartedAt: "2025-01-01T00:00:00.000Z",
      chainStartUsd: null,
      chainFeesCollectedUsd: { num: 0n, den: 1n },
      segments: [
        {
          nftTokenId: "2",
          startedAt: "2025-02-01T00:00:00.000Z",
          endedAt: null,
        },
      ],
    },
  };
  const { deleted } = deleteClosedChainSegment(automation as Record<string, unknown>, 0);
  assert.equal(deleted, false);
});
