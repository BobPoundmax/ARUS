import test from "node:test";
import assert from "node:assert/strict";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@arus/domain";
import {
  buildExitStageCalls,
  isRecoveryWalletBalanceLagging,
  liquidityBigIntFromSyncSnapshot,
  needsCollectOnly,
  resolveRebalanceTailTotals,
  resolveRecoveryWalletMintBudget,
  isRecoveryMintUnderdeployed,
} from "../src/services/uniswap/rebalanceCalls.ts";

const tickLower = -12_000;
const tickUpper = 12_000;
const sqrtP = getSqrtRatioAtTick(0);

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

test("resolveRecoveryWalletMintBudget uses full wallet when within close liquidity cap", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  const wallet = { balance0: (p0 * 55n) / 100n, balance1: (p1 * 95n) / 100n };
  const budget = resolveRecoveryWalletMintBudget(proceeds, wallet, sqrtP, tickLower, tickUpper);
  assert.equal(budget.total0, wallet.balance0);
  assert.equal(budget.total1, wallet.balance1);
});

test("per-token proceeds cap truncates USDC after partial ETH swap", () => {
  const proceeds = { amount0: 100n, amount1: 10n };
  const wallet = { balance0: 50n, balance1: 60n };
  assert.deepEqual(resolveRebalanceTailTotals(proceeds, wallet), { total0: 50n, total1: 10n });
});

test("resolveRecoveryWalletMintBudget scales down wallet that exceeds close liquidity", () => {
  const proceeds = { amount0: 100_000_000n, amount1: 100_000_000n };
  const wallet = { balance0: 500_000_000n, balance1: 500_000_000n };
  const budget = resolveRecoveryWalletMintBudget(proceeds, wallet, sqrtP, tickLower, tickUpper);
  assert.ok(budget.total0 < wallet.balance0);
  assert.ok(budget.total1 < wallet.balance1);
  assert.ok(budget.total0 > 0n);
  assert.ok(budget.total1 > 0n);
});

test("isRecoveryWalletBalanceLagging false when wallet liquidity is near close estimate", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  const wallet = { balance0: (p0 * 98n) / 100n, balance1: (p1 * 98n) / 100n };
  assert.equal(
    isRecoveryWalletBalanceLagging(proceeds, wallet, sqrtP, tickLower, tickUpper),
    false,
  );
});

test("isRecoveryWalletBalanceLagging true when wallet is far below close estimate", () => {
  const proceeds = { amount0: 1_000_000_000_000_000_000n, amount1: 100_000_000n };
  const wallet = { balance0: 10_000_000_000_000_000n, balance1: 1_000_000n };
  assert.equal(
    isRecoveryWalletBalanceLagging(proceeds, wallet, sqrtP, tickLower, tickUpper),
    true,
  );
});

test("isRecoveryMintUnderdeployed true when mint liquidity is far below close estimate", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  assert.equal(
    isRecoveryMintUnderdeployed(proceeds, targetL / 4n, sqrtP, tickLower, tickUpper),
    true,
  );
});

test("isRecoveryMintUnderdeployed false when mint liquidity matches close estimate", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  assert.equal(
    isRecoveryMintUnderdeployed(proceeds, (targetL * 95n) / 100n, sqrtP, tickLower, tickUpper),
    false,
  );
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
