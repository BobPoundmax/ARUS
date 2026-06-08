import test from "node:test";
import assert from "node:assert/strict";
import {
  collectKnownChainNftTokenIds,
  filterDiscoverCloseCandidates,
  pickOrphanRebalanceRowForPool,
  poolKeyFromSync,
} from "../src/services/uniswap/discoverRebalance.ts";
import {
  isDiscoverProtectedOrphan,
  isPositionLifecycleTerminated,
  isPositionRecovering,
  shouldDiscoverReopenClosedRow,
  shouldDiscoverSurfaceOwnedFundedNftRow,
  shouldIncludeClosedPositionInList,
  shouldIncludePositionInLiveList,
} from "../src/services/rebalance/rebalanceRecovery.ts";

const baseAuto = {
  enabled: true,
  bufferTicks: 10,
  bufferInsideEnabled: true,
  ticksBelowPrice: 60,
  ticksAbovePrice: 60,
  preMintSwapMode: "heuristic",
};

const poolSync = {
  token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  token1: "0x4200000000000000000000000000000000000006",
  fee: 500,
  liquidity: "0",
};

test("poolKeyFromSync normalizes token order", () => {
  const key = poolKeyFromSync(poolSync);
  assert.ok(key);
  assert.match(key!, /:500$/);
});

test("filterDiscoverCloseCandidates skips auto-rebalance orphan with unowned NFT", () => {
  const rows = [
    {
      id: "orphan",
      nftTokenId: "99",
      status: "active",
      automation: { autoRebalance: baseAuto, syncSnapshot: poolSync, recoveryPending: true },
    },
    {
      id: "gone",
      nftTokenId: "5",
      status: "active",
      automation: {},
    },
  ];
  const owned = new Set<string>(["2"]);
  const toClose = filterDiscoverCloseCandidates(rows, owned, new Set());
  assert.deepEqual(toClose, ["gone"]);
});

test("pickOrphanRebalanceRowForMint prefers in-flight closed orphan with recoveryPending", () => {
  const poolKey = poolKeyFromSync(poolSync)!;
  const match = pickOrphanRebalanceRowForPool(
    poolKey,
    "42",
    [
      {
        id: "closed-orphan",
        nftTokenId: "1",
        status: "closed",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync, recoveryPending: true },
        createdAt: new Date("2025-01-01"),
      },
      {
        id: "other",
        nftTokenId: "2",
        status: "active",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync },
        createdAt: new Date("2025-06-01"),
      },
    ],
    new Set(["closed-orphan"]),
  );
  assert.deepEqual(match, { positionId: "closed-orphan", oldNftTokenId: "1" });
});

test("pickOrphanRebalanceRowForPool prefers position-chain parent over newer auto row", () => {
  const poolKey = poolKeyFromSync(poolSync)!;
  const match = pickOrphanRebalanceRowForPool(
    poolKey,
    "5237414",
    [
      {
        id: "parent",
        nftTokenId: "5201053",
        status: "active",
        automation: {
          autoRebalance: baseAuto,
          syncSnapshot: { ...poolSync, liquidity: "0" },
          recoveryPending: true,
          positionChain: {
            chainStartedAt: "2025-01-01T00:00:00.000Z",
            chainStartUsd: { num: "1", den: "1" },
            chainFeesCollectedUsd: { num: "0", den: "1" },
            segments: [
              {
                nftTokenId: "5201053",
                startedAt: "2025-01-01T00:00:00.000Z",
                endedAt: null,
                startUsd: { num: "1", den: "1" },
                endUsd: null,
                closeSyncSnapshot: { ...poolSync, amount0: "1", amount1: "2" },
              },
            ],
          },
        },
        createdAt: new Date("2025-01-01"),
      },
      {
        id: "newer",
        nftTokenId: "5180587",
        status: "active",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync },
        createdAt: new Date("2025-06-01"),
      },
    ],
    new Set(),
  );
  assert.deepEqual(match, { positionId: "parent", oldNftTokenId: "5201053" });
});

test("pickOrphanRebalanceRowForPool falls back to abandoned row in same pool", () => {
  const poolKey = poolKeyFromSync(poolSync)!;
  const match = pickOrphanRebalanceRowForPool(
    poolKey,
    "5249999",
    [
      {
        id: "abandoned-parent",
        nftTokenId: "5238783",
        status: "closed",
        automation: {
          autoRebalance: baseAuto,
          syncSnapshot: poolSync,
          recoveryAbandonedAt: "2026-06-02T22:46:16.027Z",
          positionChain: {
            chainStartedAt: "2025-01-01T00:00:00.000Z",
            chainStartUsd: null,
            segments: [
              {
                nftTokenId: "5180587",
                startedAt: "2025-01-01T00:00:00.000Z",
                endedAt: "2026-05-27T22:01:22.094Z",
                startUsd: null,
                endUsd: null,
                feesEarnedUsd: null,
                ilPctAtClose: null,
                valueChangePctAtClose: null,
                closeSyncSnapshot: null,
                feeReturnPct: null,
                feeApr: null,
                closeReason: null,
              },
            ],
          },
        },
        createdAt: new Date("2025-01-01"),
      },
    ],
    new Set(),
  );
  assert.deepEqual(match, { positionId: "abandoned-parent", oldNftTokenId: "5238783" });
});

test("pickOrphanRebalanceRowForPool prefers live row over abandoned in same pool", () => {
  const poolKey = poolKeyFromSync(poolSync)!;
  const match = pickOrphanRebalanceRowForPool(
    poolKey,
    "42",
    [
      {
        id: "live",
        nftTokenId: "1",
        status: "active",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync },
        createdAt: new Date("2025-06-01"),
      },
      {
        id: "abandoned",
        nftTokenId: "2",
        status: "closed",
        automation: {
          autoRebalance: baseAuto,
          syncSnapshot: poolSync,
          recoveryAbandonedAt: "2025-01-01",
        },
        createdAt: new Date("2025-01-01"),
      },
    ],
    new Set(),
  );
  assert.deepEqual(match, { positionId: "live", oldNftTokenId: "1" });
});

test("isDiscoverProtectedOrphan true for closed row with recoveryPending", () => {
  assert.equal(
    isDiscoverProtectedOrphan(
      {
        status: "closed",
        nftTokenId: "1",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync, recoveryPending: true },
      },
      new Set(),
    ),
    true,
  );
});

test("isDiscoverProtectedOrphan false for old closed auto row without recoveryPending", () => {
  assert.equal(
    isDiscoverProtectedOrphan(
      {
        status: "closed",
        nftTokenId: "1",
        automation: { autoRebalance: baseAuto, syncSnapshot: poolSync },
      },
      new Set(),
    ),
    false,
  );
});

test("shouldIncludeClosedPositionInList when auto-rebalance enabled", () => {
  assert.equal(
    shouldIncludeClosedPositionInList(
      { autoRebalance: baseAuto, syncSnapshot: { ...poolSync, liquidity: "1000" } },
      "closed",
    ),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList({ autoRebalance: { ...baseAuto, enabled: false } }, "closed"),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList({ autoRebalance: baseAuto, recoveryAbandonedAt: "x" }, "closed"),
    false,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      {
        autoRebalance: baseAuto,
        recoveryArchivedAt: "2026-06-03",
        syncSnapshot: { ...poolSync, liquidity: "1000" },
      },
      "closed",
    ),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      {
        autoRebalance: baseAuto,
        syncSnapshot: {
          ...poolSync,
          liquidity: "0",
          tokensOwed0: "100",
          tokensOwed1: "0",
          syncedAt: "2026-06-01T00:00:00.000Z",
        },
      },
      "closed",
    ),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      {
        autoRebalance: baseAuto,
        syncSnapshot: {
          ...poolSync,
          liquidity: "0",
          tokensOwed0: "0",
          tokensOwed1: "0",
          syncedAt: "2026-06-01T00:00:00.000Z",
        },
      },
      "closed",
    ),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      {
        autoRebalance: baseAuto,
        syncSnapshot: {
          ...poolSync,
          liquidity: "0",
          tokensOwed0: "0",
          tokensOwed1: "0",
          syncedAt: "2026-06-01T00:00:00.000Z",
        },
      },
      "active",
    ),
    true,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      {
        autoRebalance: baseAuto,
        nftTrackingDriftAt: "2026-06-05T00:00:00.000Z",
        syncSnapshot: {
          ...poolSync,
          liquidity: "0",
          tokensOwed0: "0",
          tokensOwed1: "0",
        },
      },
      "active",
    ),
    true,
  );
});

test("shouldIncludePositionInLiveList excludes burned NFTs not owned by executor", () => {
  const owned = new Set(["5262067"]);
  const burnedRow = {
    autoRebalance: baseAuto,
    syncSnapshot: {
      ...poolSync,
      liquidity: "0",
      tokensOwed0: "0",
      tokensOwed1: "0",
      syncedAt: "2026-06-01T00:00:00.000Z",
    },
  };
  assert.equal(
    shouldIncludePositionInLiveList(burnedRow, "closed", "4773811", owned),
    false,
  );
  assert.equal(
    shouldIncludePositionInLiveList(burnedRow, "closed", "5262067", owned),
    true,
  );
  assert.equal(
    shouldIncludePositionInLiveList(
      { autoRebalance: baseAuto, recoveryPending: true },
      "closed",
      "4773811",
      owned,
    ),
    true,
  );
});

test("isPositionRecovering for closed auto-rebalance orphan with recoveryPending", () => {
  assert.equal(
    isPositionRecovering({
      automation: { autoRebalance: baseAuto, syncSnapshot: poolSync, recoveryPending: true },
      status: "closed",
      rebalanceInFlight: false,
      hasPendingRebalanceJob: false,
    }),
    true,
  );
});

test("isPositionRecovering false for old closed auto row", () => {
  assert.equal(
    isPositionRecovering({
      automation: { autoRebalance: baseAuto, syncSnapshot: poolSync },
      status: "closed",
      rebalanceInFlight: false,
      hasPendingRebalanceJob: false,
    }),
    false,
  );
});

test("collectKnownChainNftTokenIds gathers current, chain and archived segment NFTs", () => {
  const known = collectKnownChainNftTokenIds([
    {
      id: "p1",
      nftTokenId: "300",
      status: "active",
      automation: {
        positionChain: {
          chainStartedAt: "2025-01-01T00:00:00.000Z",
          chainStartUsd: { num: "1", den: "1" },
          chainFeesCollectedUsd: { num: "0", den: "1" },
          segments: [
            { nftTokenId: "100", startedAt: "2025-01-01T00:00:00.000Z", endedAt: "2025-02-01T00:00:00.000Z", startUsd: { num: "1", den: "1" }, endUsd: { num: "1", den: "1" } },
            { nftTokenId: "300", startedAt: "2025-02-01T00:00:00.000Z", endedAt: null, startUsd: { num: "1", den: "1" }, endUsd: null },
          ],
        },
        archivedChainSegments: [{ nftTokenId: "50" }, { nftTokenId: 7 }],
      },
    },
  ]);
  assert.equal(known.has("300"), true, "current/active segment NFT");
  assert.equal(known.has("100"), true, "ended chain segment NFT (rebalance leftover)");
  assert.equal(known.has("50"), true, "archived segment NFT");
  assert.equal(known.has("7"), true, "numeric archived segment NFT coerced to string");
  assert.equal(known.has("999"), false);
});

test("filterDiscoverCloseCandidates never closes archived or user-deleted rows", () => {
  const rows = [
    {
      id: "archived-user-deleted",
      nftTokenId: "5239879",
      status: "archived",
      automation: { recoveryArchivedAt: "2026-06-03T00:00:00.000Z", autoRebalance: baseAuto },
    },
    {
      id: "active-gone",
      nftTokenId: "5",
      status: "active",
      automation: {},
    },
  ];
  const owned = new Set<string>(["999"]);
  const toClose = filterDiscoverCloseCandidates(rows, owned, new Set());
  assert.deepEqual(toClose, ["active-gone"]);
});

test("isPositionLifecycleTerminated blocks discover from un-archiving / un-abandoning", () => {
  // Archived rows are intentionally deleted by the user — discover must not reopen.
  assert.equal(isPositionLifecycleTerminated("archived", {}), true);
  // Stopped (abandoned) recovery also sticks.
  assert.equal(isPositionLifecycleTerminated("closed", { recoveryAbandonedAt: "2025-01-01" }), true);
  assert.equal(isPositionLifecycleTerminated("closed", { recoveryArchivedAt: "2025-01-01" }), false);
  assert.equal(isPositionLifecycleTerminated("closed", {}), false);
  assert.equal(isPositionLifecycleTerminated("inactive", {}), false);
});

test("shouldDiscoverReopenClosedRow only for mid-recovery closed rows", () => {
  assert.equal(shouldDiscoverReopenClosedRow("closed", {}), false);
  assert.equal(
    shouldDiscoverReopenClosedRow("closed", { recoveryPending: true, autoRebalance: baseAuto }),
    true,
  );
  assert.equal(shouldDiscoverReopenClosedRow("archived", {}), false);
});

test("shouldDiscoverSurfaceOwnedFundedNftRow surfaces hidden active and abandoned closed rows", () => {
  const funded = { liquidity: 1000n, owed0: 0n, owed1: 0n };
  const empty = { liquidity: 0n, owed0: 0n, owed1: 0n };
  const owedOnly = { liquidity: 0n, owed0: 50n, owed1: 0n };
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "active",
      { recoveryArchivedAt: "2026-06-03", autoRebalance: baseAuto },
      empty,
    ),
    false,
  );
  assert.equal(
    shouldIncludeClosedPositionInList(
      { recoveryArchivedAt: "2026-06-03", autoRebalance: baseAuto },
      "active",
    ),
    true,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "closed",
      { recoveryAbandonedAt: "2026-06-03", autoRebalance: baseAuto },
      funded,
    ),
    true,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "archived",
      { autoRebalance: baseAuto },
      funded,
    ),
    true,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "closed",
      { autoRebalance: baseAuto },
      owedOnly,
    ),
    true,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow("active", { autoRebalance: baseAuto }, empty),
    false,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "closed",
      { autoRebalance: baseAuto },
      empty,
    ),
    false,
  );
  assert.equal(
    shouldDiscoverSurfaceOwnedFundedNftRow(
      "active",
      { autoRebalance: baseAuto },
      funded,
    ),
    true,
  );
});
