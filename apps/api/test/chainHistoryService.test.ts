import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAdminGroupsFromFlatSegments,
  flattenChainHistoryForAdmin,
  flattenChainHistoryForUser,
  groupChainHistoryForAdmin,
  hideChainSegmentByUser,
  purgeChainSegmentPermanently,
} from "../src/services/rebalance/chainHistoryService.js";
import { parseChain } from "../src/services/positionPerformanceService.js";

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
  assert.equal(out[0]!.segmentSource, "chain");
  assert.equal(out[0]!.hiddenByUserAt, null);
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

test("buildAdminGroupsFromFlatSegments matches flatten segment count", () => {
  const flat = flattenChainHistoryForAdmin(sampleRows);
  const grouped = buildAdminGroupsFromFlatSegments(flat, sampleRows);
  const groupedCount = grouped.reduce((n, p) => n + p.segments.length, 0);
  assert.equal(flat.length, groupedCount);
  assert.equal(flat[0]!.nftTokenId, grouped[0]!.segments[0]!.nftTokenId);
  assert.equal(flat[0]!.segmentIndex, grouped[0]!.segments[0]!.segmentIndex);
});

test("hideChainSegmentByUser hides active segment in place", () => {
  const automation = {
    positionChain: {
      chainStartedAt: "2025-01-01T00:00:00.000Z",
      chainStartUsd: { num: 100n, den: 1n },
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
  const { automation: next, hidden } = hideChainSegmentByUser(
    automation as Record<string, unknown>,
    0,
    "2025-03-01T00:00:00.000Z",
  );
  assert.equal(hidden, true);
  const chain = parseChain(next.positionChain);
  assert.equal(chain?.segments.length, 1);
  assert.equal(chain?.segments[0]?.hiddenByUserAt, "2025-03-01T00:00:00.000Z");
});

test("hideChainSegmentByUser serializes positionChain for JSON storage", () => {
  const automation = {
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
          closeReason: "rebalance",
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
  assert.doesNotThrow(() => JSON.stringify(next));
  const stored = JSON.parse(JSON.stringify(next)) as Record<string, unknown>;
  const rows = [
    {
      id: "p1",
      userId: "u1",
      chainId: 8453,
      label: "Test",
      nftTokenId: "1",
      status: "active",
      automation: stored,
    },
  ] as Parameters<typeof flattenChainHistoryForUser>[0];
  assert.equal(flattenChainHistoryForUser(rows).length, 0);
});

test("flattenChainHistoryForUser excludes user-hidden segments", () => {
  const rows = [
    {
      ...sampleRows[0]!,
      automation: {
        ...sampleRows[0]!.automation,
        positionChain: {
          ...(sampleRows[0]!.automation as { positionChain: object }).positionChain,
          segments: [
            {
              ...(sampleRows[0]!.automation as { positionChain: { segments: object[] } }).positionChain
                .segments[0]!,
              hiddenByUserAt: "2025-03-01T00:00:00.000Z",
            },
          ],
        },
      },
    },
  ] as Parameters<typeof flattenChainHistoryForUser>[0];
  assert.equal(flattenChainHistoryForUser(rows).length, 0);
  assert.equal(flattenChainHistoryForAdmin(rows).length, 1);
  assert.equal(flattenChainHistoryForAdmin(rows)[0]!.hiddenByUserAt, "2025-03-01T00:00:00.000Z");
});

test("flattenChainHistoryForAdmin includes legacy archived segments", () => {
  const rows = [
    {
      id: "p2",
      userId: "u1",
      chainId: 8453,
      label: "Archived",
      nftTokenId: "9",
      status: "active",
      automation: {
        archivedChainSegments: [
          {
            nftTokenId: "50",
            startedAt: "2024-12-01T00:00:00.000Z",
            endedAt: "2024-12-15T00:00:00.000Z",
            closeReason: "rebalance",
          },
        ],
        syncSnapshot: { token0: "0xa", token1: "0xb", fee: 500 },
      },
    },
  ] as Parameters<typeof flattenChainHistoryForAdmin>[0];

  const out = flattenChainHistoryForAdmin(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.segmentSource, "archived");
  assert.equal(out[0]!.nftTokenId, "50");
});

test("purgeChainSegmentPermanently removes chain and archived segments", () => {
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
        },
        {
          nftTokenId: "2",
          startedAt: "2025-02-01T00:00:00.000Z",
          endedAt: null,
        },
      ],
    },
    archivedChainSegments: [
      {
        nftTokenId: "0",
        startedAt: "2024-12-01T00:00:00.000Z",
        endedAt: "2024-12-15T00:00:00.000Z",
      },
    ],
  } as Record<string, unknown>;

  const purgedClosed = purgeChainSegmentPermanently(automation, 0, "chain");
  assert.equal(purgedClosed.purged, true);
  assert.equal(parseChain(purgedClosed.automation.positionChain)?.segments.length, 1);

  const purgedArchived = purgeChainSegmentPermanently(purgedClosed.automation, 0, "archived");
  assert.equal(purgedArchived.purged, true);
  assert.equal(purgedArchived.automation.archivedChainSegments, undefined);
});
