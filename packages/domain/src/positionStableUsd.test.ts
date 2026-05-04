import { describe, expect, it } from "vitest";
import {
  resolveStableSide,
  spotHuman1Per0Rational,
  stablecoinHumanEquivalent,
} from "./positionStableUsd.js";

describe("resolveStableSide", () => {
  it("returns token1 when only token1 is USDC", () => {
    expect(resolveStableSide("WETH", "USDC")).toBe("token1");
  });
  it("returns token0 when only token0 is USDT", () => {
    expect(resolveStableSide("USDT", "WBTC")).toBe("token0");
  });
  it("returns null when neither is a configured stable", () => {
    expect(resolveStableSide("WETH", "WBTC")).toBe(null);
  });
  it("defaults to token1 when both are stables", () => {
    expect(resolveStableSide("USDC", "USDT")).toBe("token1");
  });
});

const Q96 = 1n << 96n;

describe("stablecoinHumanEquivalent", () => {
  it("sums token1 leg and token0 converted at spot when stable is token1 (integer decimals)", () => {
    const dec0 = 0;
    const dec1 = 0;
    /** sqrtPriceX96 = Q96 ⇒ human token1 per token0 = 1 when dec0 = dec1 = 0. */
    const sqrtPriceX96 = Q96;
    const spot = spotHuman1Per0Rational(sqrtPriceX96, dec0, dec1);
    expect(spot).not.toBeNull();
    expect(spot!.num).toBe(spot!.den);

    const r = stablecoinHumanEquivalent(3n, 4n, dec0, dec1, sqrtPriceX96, "token1");
    expect(r).not.toBeNull();
    expect(r!.num / r!.den).toBe(7n);
  });

  it("uses token0 as numeraire when stable is token0", () => {
    const dec0 = 0;
    const dec1 = 0;
    const sqrtPriceX96 = Q96;
    const r = stablecoinHumanEquivalent(3n, 4n, dec0, dec1, sqrtPriceX96, "token0");
    expect(r).not.toBeNull();
    expect(r!.num / r!.den).toBe(7n);
  });

  it("returns null for non-positive sqrtPriceX96", () => {
    expect(stablecoinHumanEquivalent(1n, 1n, 6, 18, 0n, "token1")).toBe(null);
  });
});
