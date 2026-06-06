import test from "node:test";
import assert from "node:assert/strict";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@arus/domain";
import { seedRegistryCacheForTests } from "../src/services/registry.ts";
import {
  buildExitStageCalls,
  buildRebalancePipelineCalls,
  depositUsdFromAutomation,
  isMintBelowDepositThreshold,
  isRecoveryWalletBalanceLagging,
  isUsdBelowFraction,
  liquidityBigIntFromSyncSnapshot,
  needsCollectOnly,
  REBALANCE_MIN_DEPLOY_DEPOSIT_BPS,
  RECOVERY_WALLET_LAG_MIN_BPS,
  resolveRebalanceTailTotals,
  resolveRecoveryWalletMintBudget,
  isRecoveryMintUnderdeployed,
  isPositionValueBelowDepositThreshold,
} from "../src/services/uniswap/rebalanceCalls.ts";
import { computeRebalanceMintDesiredAmounts } from "../src/services/uniswap/autoRebalance.ts";

seedRegistryCacheForTests({
  chainId: 8453,
  tokens: [
    {
      symbol: "USDC",
      address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      decimals: 6,
    },
    {
      symbol: "WETH",
      address: "0x4200000000000000000000000000000000000006",
      decimals: 18,
    },
  ],
});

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

test("RECOVERY_WALLET_LAG_MIN_BPS is 75%", () => {
  assert.equal(RECOVERY_WALLET_LAG_MIN_BPS, 7_500n);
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

test("isRecoveryWalletBalanceLagging false at 80% of close estimate (75% threshold)", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  const wallet = { balance0: (p0 * 80n) / 100n, balance1: (p1 * 80n) / 100n };
  assert.equal(
    isRecoveryWalletBalanceLagging(proceeds, wallet, sqrtP, tickLower, tickUpper),
    false,
  );
});

test("isRecoveryWalletBalanceLagging true at 70% of close estimate (75% threshold)", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const proceeds = { amount0: p0, amount1: p1 };
  const wallet = { balance0: (p0 * 70n) / 100n, balance1: (p1 * 70n) / 100n };
  assert.equal(
    isRecoveryWalletBalanceLagging(proceeds, wallet, sqrtP, tickLower, tickUpper),
    true,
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

test("REBALANCE_MIN_DEPLOY_DEPOSIT_BPS is 10%", () => {
  assert.equal(REBALANCE_MIN_DEPLOY_DEPOSIT_BPS, 1_000n);
});

test("isUsdBelowFraction true when deployable is below 10% of deposit", () => {
  assert.equal(
    isUsdBelowFraction({ num: 5n, den: 1n }, { num: 100n, den: 1n }),
    true,
  );
});

test("isUsdBelowFraction false when deployable is at or above 10% of deposit", () => {
  // exactly 10% is not "below"
  assert.equal(isUsdBelowFraction({ num: 10n, den: 1n }, { num: 100n, den: 1n }), false);
  assert.equal(isUsdBelowFraction({ num: 80n, den: 1n }, { num: 100n, den: 1n }), false);
});

test("isUsdBelowFraction skips (false) when deposit or deployable unknown or deposit non-positive", () => {
  assert.equal(isUsdBelowFraction(null, { num: 100n, den: 1n }), false);
  assert.equal(isUsdBelowFraction({ num: 5n, den: 1n }, null), false);
  assert.equal(isUsdBelowFraction({ num: 5n, den: 1n }, { num: 0n, den: 1n }), false);
});

test("depositUsdFromAutomation prefers chainStartUsd, falls back to baseline", () => {
  assert.deepEqual(
    depositUsdFromAutomation({
      positionChain: { chainStartUsd: { num: "100", den: "1" } },
      performanceBaseline: { usd: { num: "50", den: "1" } },
    }),
    { num: 100n, den: 1n },
  );
  assert.deepEqual(
    depositUsdFromAutomation({ performanceBaseline: { usd: { num: "50", den: "1" } } }),
    { num: 50n, den: 1n },
  );
  assert.equal(depositUsdFromAutomation({}), null);
  assert.equal(depositUsdFromAutomation(null), null);
});

test("isMintBelowDepositThreshold safely skips (false) when token meta unavailable", () => {
  // No registry seeded in unit tests -> token meta is null -> guard must not block (returns false).
  assert.equal(
    isMintBelowDepositThreshold({
      chainId: 8453,
      automation: { positionChain: { chainStartUsd: { num: "100", den: "1" } } },
      syncSnapshot: {
        token0: "0x0000000000000000000000000000000000000002",
        token1: "0x0000000000000000000000000000000000000003",
      },
      amount0Desired: 1n,
      amount1Desired: 0n,
      sqrtP: 1n << 96n,
    }),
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

test("isPositionValueBelowDepositThreshold includes uncollected fees in deployable value", () => {
  const baseSync = {
    amount0: "0",
    amount1: "0",
    token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    token1: "0x4200000000000000000000000000000000000006",
    sqrtPriceX96:
      "14614467034852101032872730522039888223787239703017855885183993609478489105909673545",
  };
  const depositAutomation = {
    positionChain: { chainStartUsd: { num: "10000", den: "1" } },
  };
  const feesOnly = { ...baseSync, uncollectedFees0: "100000000", uncollectedFees1: "0" };
  const amounts = computeRebalanceMintDesiredAmounts(feesOnly);
  assert.equal(amounts.amount0Desired, 100000000n);
  assert.equal(
    isPositionValueBelowDepositThreshold(8453, {
      ...depositAutomation,
      syncSnapshot: feesOnly,
    }),
    true,
  );
  assert.equal(
    isPositionValueBelowDepositThreshold(8453, {
      ...depositAutomation,
      syncSnapshot: { ...baseSync, uncollectedFees0: "1000000000", uncollectedFees1: "0" },
    }),
    false,
  );
});

const tailAutomation = {
  autoRebalance: {
    enabled: true,
    bufferTicks: 10,
    bufferInsideEnabled: false,
    ticksBelowPrice: 60,
    ticksAbovePrice: 60,
    preMintSwapMode: "heuristic",
  },
  syncSnapshot: {
    tickLower,
    tickUpper,
    poolTick: 0,
    tickSpacing: 60,
    liquidity: "0",
    sqrtPriceX96: sqrtP.toString(),
    token0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    token1: "0x4200000000000000000000000000000000000006",
    fee: 500,
    amount0: "0",
    amount1: "0",
  },
  positionChain: { chainStartUsd: { num: "10000", den: "1" } },
};

test("normal auto-rebalance tail budget uses per-token cap without recovery lag semantics", () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const wallet0 = (p0 * 72n) / 100n;
  const wallet1 = (p1 * 72n) / 100n;
  const resolved = resolveRebalanceTailTotals(
    { amount0: p0, amount1: p1 },
    { balance0: wallet0, balance1: wallet1 },
  );
  assert.equal(resolved.total0, wallet0);
  assert.equal(resolved.total1, wallet1);
  assert.equal(
    isRecoveryWalletBalanceLagging(
      { amount0: p0, amount1: p1 },
      { balance0: wallet0, balance1: wallet1 },
      sqrtP,
      tickLower,
      tickUpper,
    ),
    true,
  );
});

test("buildRebalancePipelineCalls recovery wallet tail lag-checks at 72% wallet", async () => {
  const targetL = 5n * 10n ** 17n;
  const { amount0: p0, amount1: p1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, targetL);
  const wallet0 = (p0 * 72n) / 100n;
  const wallet1 = (p1 * 72n) / 100n;
  const mockClient = {} as import("viem").PublicClient;
  const out = await buildRebalancePipelineCalls(mockClient, {
    chainId: 8453,
    recipient: "0x0000000000000000000000000000000000000001",
    nftTokenId: 1n,
    automation: tailAutomation,
    stage: "tail",
    tailTotalsSource: "wallet",
    walletBalance0: wallet0,
    walletBalance1: wallet1,
    exitProceeds0: p0,
    exitProceeds1: p1,
  });
  assert.ok(out && "error" in out);
  assert.equal(out.error, "recovery_wallet_balance_lagging");
});
