import test from "node:test";
import assert from "node:assert/strict";
import {
  buildExitStageCalls,
  liquidityBigIntFromSyncSnapshot,
  needsCollectOnly,
  resolveRebalanceTailTotals,
} from "../src/services/uniswap/rebalanceCalls.ts";

test("liquidityBigIntFromSyncSnapshot reads bigint liquidity", () => {
  assert.equal(liquidityBigIntFromSyncSnapshot({ liquidity: "42" }), 42n);
  assert.equal(liquidityBigIntFromSyncSnapshot(null), 0n);
});

test("needsCollectOnly when liquidity zero and tokens owed", () => {
  assert.equal(
    needsCollectOnly({
      liquidity: "0",
      tokensOwed0: "100",
      tokensOwed1: "0",
      uncollectedFees0: "0",
      uncollectedFees1: "0",
    }),
    true,
  );
  assert.equal(
    needsCollectOnly({
      liquidity: "1",
      tokensOwed0: "0",
      tokensOwed1: "0",
    }),
    false,
  );
});

test("resolveRebalanceTailTotals caps by wallet when wallet exceeds proceeds", () => {
  assert.deepEqual(
    resolveRebalanceTailTotals(
      { amount0: 25n, amount1: 75n },
      { balance0: 115n, balance1: 200n },
    ),
    { total0: 25n, total1: 75n },
  );
});

test("resolveRebalanceTailTotals caps by wallet when wallet is below proceeds", () => {
  assert.deepEqual(
    resolveRebalanceTailTotals(
      { amount0: 100n, amount1: 200n },
      { balance0: 80n, balance1: 150n },
    ),
    { total0: 80n, total1: 150n },
  );
});

test("resolveRebalanceTailTotals without wallet returns proceeds unchanged", () => {
  assert.deepEqual(resolveRebalanceTailTotals({ amount0: 10n, amount1: 20n }), {
    total0: 10n,
    total1: 20n,
  });
});

test("buildExitStageCalls skipToTail when liquidity zero and nothing owed", async () => {
  const out = await buildExitStageCalls({
    chainId: 8453,
    recipient: "0x0000000000000000000000000000000000000001",
    nftTokenId: 1n,
    automation: {
      syncSnapshot: {
        liquidity: "0",
        token0: "0x0000000000000000000000000000000000000002",
        token1: "0x0000000000000000000000000000000000000003",
        fee: 500,
      },
    },
  });
  assert.equal("skipToTail" in out && out.skipToTail, true);
});
