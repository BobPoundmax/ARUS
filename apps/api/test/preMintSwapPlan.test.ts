import test from "node:test";
import assert from "node:assert/strict";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@arus/domain";
import {
  buildPostSwapMintPreview,
  detectSurplusTokenIn,
  imbalanceGap,
} from "../src/services/uniswap/preMintSwapPlan.js";

const tickLower = -12_000;
const tickUpper = 12_000;
const sqrtP = getSqrtRatioAtTick(0);

test("detectSurplusTokenIn returns null when balances match range ratio", () => {
  const liquidity = 10n ** 18n;
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
  assert.equal(detectSurplusTokenIn(sqrtP, tickLower, tickUpper, amount0, amount1), null);
  assert.ok(imbalanceGap(sqrtP, tickLower, tickUpper, amount0, amount1) <= 3n);
});

test("detectSurplusTokenIn flags excess token1", () => {
  const liquidity = 10n ** 18n;
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
  assert.equal(detectSurplusTokenIn(sqrtP, tickLower, tickUpper, amount0, amount1 * 2n), false);
});

test("detectSurplusTokenIn flags excess token0", () => {
  const liquidity = 10n ** 18n;
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
  assert.equal(detectSurplusTokenIn(sqrtP, tickLower, tickUpper, amount0 * 2n, amount1), true);
});

test("buildPostSwapMintPreview uses both balances up to curve limit", () => {
  const liquidity = 10n ** 16n;
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, liquidity);
  const preview = buildPostSwapMintPreview(sqrtP, tickLower, tickUpper, amount0 * 2n, amount1 * 2n);
  assert.notEqual(preview, null);
  assert.ok(preview!.amount0Desired <= amount0 * 2n);
  assert.ok(preview!.amount1Desired <= amount1 * 2n);
  assert.ok(preview!.liquidity > 0n);
});

test("buildPostSwapMintPreview returns null for zero balances", () => {
  assert.equal(buildPostSwapMintPreview(sqrtP, tickLower, tickUpper, 0n, 0n), null);
});
