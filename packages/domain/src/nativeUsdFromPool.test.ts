import test from "node:test";
import assert from "node:assert/strict";
import { nativeUsdPerUnitFromPoolSpot } from "./nativeUsdFromPool.js";

const Q192 = 1n << 192n;

function isqrt(n: bigint): bigint {
  if (n <= 0n) return 0n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** Build sqrtPriceX96 so human token1 per token0 = targetHuman1Per0. */
function sqrtPriceX96ForHuman1Per0(
  targetHuman1Per0: number,
  dec0: number,
  dec1: number,
): bigint {
  const targetNum = BigInt(Math.round(targetHuman1Per0 * 1e8));
  const sqrt2 = (targetNum * Q192 * 10n ** BigInt(dec1)) / (10n ** BigInt(dec0) * 10n ** 8n);
  return isqrt(sqrt2);
}

test("nativeUsdPerUnitFromPoolSpot: WETH token0, USDC token1", () => {
  const sqrtPriceX96 = sqrtPriceX96ForHuman1Per0(2500, 18, 6);
  const usd = nativeUsdPerUnitFromPoolSpot({
    sqrtPriceX96,
    wrappedIsToken0: true,
    dec0: 18,
    dec1: 6,
  });
  assert.ok(usd);
  const n = Number(usd);
  assert.ok(Math.abs(n - 2500) < 1, `expected ~2500, got ${usd}`);
});

test("nativeUsdPerUnitFromPoolSpot: USDC token0, WETH token1 (inverted layout)", () => {
  const sqrtPriceX96 = sqrtPriceX96ForHuman1Per0(1 / 2500, 6, 18);
  const usd = nativeUsdPerUnitFromPoolSpot({
    sqrtPriceX96,
    wrappedIsToken0: false,
    dec0: 6,
    dec1: 18,
  });
  assert.ok(usd);
  const n = Number(usd);
  assert.ok(Math.abs(n - 2500) < 1, `expected ~2500, got ${usd}`);
});

test("nativeUsdPerUnitFromPoolSpot returns null for zero sqrt", () => {
  assert.equal(
    nativeUsdPerUnitFromPoolSpot({
      sqrtPriceX96: 0n,
      wrappedIsToken0: true,
      dec0: 18,
      dec1: 6,
    }),
    null,
  );
});
