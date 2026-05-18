import { describe, expect, it } from "vitest";
import { computeDelegationSpendCaps } from "./delegationSpendCaps.js";

describe("computeDelegationSpendCaps", () => {
  it("returns 4x total value in each token for USDC/WETH-style pool", () => {
    const caps = computeDelegationSpendCaps({
      amount0: 1_000_000n,
      amount1: 0n,
      sqrtPriceX96: 79228162514264337593543950336n,
      dec0: 6,
      dec1: 18,
      symbol0: "USDC",
      symbol1: "WETH",
    });
    expect(caps).not.toBeNull();
    expect(caps!.stableSide).toBe("token0");
    expect(caps!.maxSpend0).toBeGreaterThanOrEqual(4_000_000n);
    expect(caps!.maxSpend1).toBeGreaterThan(0n);
  });

  it("returns null without stable leg", () => {
    const caps = computeDelegationSpendCaps({
      amount0: 1n,
      amount1: 1n,
      sqrtPriceX96: 79228162514264337593543950336n,
      dec0: 18,
      dec1: 18,
      symbol0: "WETH",
      symbol1: "WBTC",
    });
    expect(caps).toBeNull();
  });
});
