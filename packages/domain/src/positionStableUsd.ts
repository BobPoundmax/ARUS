/** Q96² scale used by Uniswap v3 slot0 sqrtPriceX96. */
const Q192 = 1n << 192n;

export type StableSide = "token0" | "token1";

/**
 * Human token1 per token0 from slot0 sqrtPriceX96 (token0 address sorts before token1).
 * Same construction as spot math in the web create-position flow.
 */
export function spotHuman1Per0Rational(
  sqrtPriceX96: bigint,
  dec0: number,
  dec1: number,
): { num: bigint; den: bigint } | null {
  if (sqrtPriceX96 <= 0n) return null;
  const num = sqrtPriceX96 * sqrtPriceX96 * 10n ** BigInt(dec0);
  const den = Q192 * 10n ** BigInt(dec1);
  if (den === 0n) return null;
  return { num, den };
}

/**
 * Resolve which token leg is treated as ~USD (USDC/USDT from registry symbols).
 * When both legs are stables, values are expressed in token1 human units (pool-implied cross).
 */
export function resolveStableSide(
  symbol0: string | null,
  symbol1: string | null,
): StableSide | null {
  const s0 = symbol0?.toUpperCase() ?? "";
  const s1 = symbol1?.toUpperCase() ?? "";
  const st0 = s0 === "USDC" || s0 === "USDT";
  const st1 = s1 === "USDC" || s1 === "USDT";
  if (st0 && st1) return "token1";
  if (st1) return "token1";
  if (st0) return "token0";
  return null;
}

/**
 * Total position value as a rational in **human** stablecoin units (not wei).
 * Returns numerator/denominator with stableSide determining which stable token defines "USD".
 */
export function stablecoinHumanEquivalent(
  amount0: bigint,
  amount1: bigint,
  dec0: number,
  dec1: number,
  sqrtPriceX96: bigint,
  stableSide: StableSide,
): { num: bigint; den: bigint } | null {
  const spot = spotHuman1Per0Rational(sqrtPriceX96, dec0, dec1);
  if (!spot) return null;
  const { num, den } = spot;
  const d0 = 10n ** BigInt(dec0);
  const d1 = 10n ** BigInt(dec1);

  if (stableSide === "token1") {
    const N = amount1 * den * d0 + amount0 * num * d1;
    const D = den * d0 * d1;
    return { num: N, den: D };
  }

  const N = amount0 * num * d1 + amount1 * den * d0;
  const D = num * d0 * d1;
  return { num: N, den: D };
}
