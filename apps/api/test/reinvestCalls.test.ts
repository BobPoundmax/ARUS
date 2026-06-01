import test from "node:test";
import assert from "node:assert/strict";
import { uncollectedFeeAmountsFromSyncSnapshot } from "@arus/domain";
import { buildReinvestPipelineCalls } from "../src/services/uniswap/reinvestCalls.ts";

test("uncollectedFeeAmountsFromSyncSnapshot used for reinvest scope", () => {
  const { fee0, fee1 } = uncollectedFeeAmountsFromSyncSnapshot({
    uncollectedFees0: "100",
    uncollectedFees1: "200",
    tokensOwed0: "1",
    tokensOwed1: "2",
  });
  assert.equal(fee0, 100n);
  assert.equal(fee1, 200n);
});

test("buildReinvestPipelineCalls rejects missing sync snapshot", async () => {
  const out = await buildReinvestPipelineCalls({} as never, {
    chainId: 8453,
    recipient: "0x0000000000000000000000000000000000000001",
    nftTokenId: 1n,
    automation: {},
  });
  assert.equal("error" in out && out.error, "missing_sync_snapshot");
});

test("buildReinvestPipelineCalls rejects zero uncollected fees", async () => {
  const out = await buildReinvestPipelineCalls({} as never, {
    chainId: 8453,
    recipient: "0x0000000000000000000000000000000000000001",
    nftTokenId: 1n,
    automation: {
      syncSnapshot: {
        liquidity: "1000",
        token0: "0x0000000000000000000000000000000000000002",
        token1: "0x0000000000000000000000000000000000000003",
        fee: 500,
        tickLower: 100,
        tickUpper: 200,
        poolTick: 150,
        uncollectedFees0: "0",
        uncollectedFees1: "0",
      },
    },
  });
  assert.equal("error" in out && out.error, "reinvest_no_uncollected_fees");
});
