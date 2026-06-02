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
import { hideChainSegmentByUser } from "../src/services/rebalance/chainHistoryService.js";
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

test("filterDiscoverCloseCandidates skips auto-rebalance zero-liquidity orphan", () => {
  const rows = [
    {
      id: "orphan",
      nftTokenId: "99",
      status: "active",
      automation: {
        autoRebalance: {
          enabled: true,
          bufferTicks: 10,
          bufferInsideEnabled: true,
          ticksBelowPrice: 60,
          ticksAbovePrice: 60,
          preMintSwapMode: "heuristic",
        },
        syncSnapshot: {
          token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          token1: "0x4200000000000000000000000000000000000006",
          fee: 500,
          liquidity: "0",
        },
      },
    },
  ];
  const toClose = filterDiscoverCloseCandidates(rows, new Set(), new Set());
  assert.deepEqual(toClose, []);
});

test("markRebalanceInFlight and clearRebalanceInFlight", () => {
  const marked = markRebalanceInFlight({ foo: 1 }, "manual_rebalance");
  assert.equal(isRebalanceInFlightAutomation(marked), true);
  assert.equal(marked.pendingRebalanceCloseReason, "manual_rebalance");
  const cleared = clearRebalanceInFlight(marked);
  assert.equal(isRebalanceInFlightAutomation(cleared), false);
  assert.equal(cleared.pendingRebalanceCloseReason, undefined);
});

test("hideChainSegmentByUser hides closed segment in place", () => {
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
  const { automation: next, hidden } = hideChainSegmentByUser(
    automation as Record<string, unknown>,
    0,
    "2025-03-01T00:00:00.000Z",
  );
  assert.equal(hidden, true);
  const chain = parseChain(next.positionChain);
  assert.equal(chain?.segments.length, 2);
  assert.equal(chain?.segments[0]?.hiddenByUserAt, "2025-03-01T00:00:00.000Z");
  assert.equal(chain?.segments[1]?.nftTokenId, "2");
});

test("hideChainSegmentByUser hides active segment", () => {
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
  const { hidden } = hideChainSegmentByUser(automation as Record<string, unknown>, 0);
  assert.equal(hidden, true);
});
