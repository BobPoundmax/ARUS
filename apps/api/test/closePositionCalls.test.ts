import assert from "node:assert/strict";
import test from "node:test";
import { seedRegistryCacheForTests } from "../src/services/registry.ts";
import {
  buildNextCloseExitCall,
  buildPositionCloseCalls,
  isPositionClearedForBurn,
} from "../src/services/uniswap/closePositionCalls.ts";
import type { PositionOnchainSnapshot } from "../src/services/uniswap/readPosition.ts";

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

const baseSnap = (): PositionOnchainSnapshot => ({
  token0: "0x0000000000000000000000000000000000000001",
  token1: "0x0000000000000000000000000000000000000002",
  fee: 3000,
  tickLower: -100,
  tickUpper: 100,
  liquidity: "0",
  tokensOwed0: "0",
  tokensOwed1: "0",
  uncollectedFees0: "0",
  uncollectedFees1: "0",
  poolAddress: null,
  sqrtPriceX96: null,
  poolTick: null,
  tickSpacing: null,
  poolLiquidity: null,
  amount0: "0",
  amount1: "0",
});

test("isPositionClearedForBurn true only when liquidity and owed are zero", () => {
  assert.equal(isPositionClearedForBurn(baseSnap()), true);
  assert.equal(isPositionClearedForBurn({ ...baseSnap(), liquidity: "1" }), false);
  assert.equal(isPositionClearedForBurn({ ...baseSnap(), tokensOwed1: "5" }), false);
});

test("buildNextCloseExitCall prefers decrease when liquidity remains", () => {
  const snap = { ...baseSnap(), liquidity: "999" };
  const call = buildNextCloseExitCall(8453, 1n, "0x0000000000000000000000000000000000000003", snap);
  assert.ok(call);
  assert.notEqual(call!.data, "0x");
});

test("buildNextCloseExitCall collects when liquidity is zero but tokens remain", () => {
  const owed = buildNextCloseExitCall(
    8453,
    1n,
    "0x0000000000000000000000000000000000000003",
    { ...baseSnap(), tokensOwed0: "100" },
  );
  assert.ok(owed);

  const fees = buildNextCloseExitCall(
    8453,
    1n,
    "0x0000000000000000000000000000000000000003",
    { ...baseSnap(), uncollectedFees1: "42" },
  );
  assert.ok(fees);
});

test("buildPositionCloseCalls uses double collect when exit is non-trivial", () => {
  const calls = buildPositionCloseCalls(
    8453,
    5248179n,
    "0x0000000000000000000000000000000000000003",
    { ...baseSnap(), liquidity: "1000", uncollectedFees0: "1" },
  );
  assert.equal(calls.length, 4);
  assert.match(calls[calls.length - 1]!.data, /^0x42966c68/);
});
