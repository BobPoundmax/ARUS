import { spotHuman1Per0Rational } from "./positionStableUsd.js";

export type NativeUsdFromPoolParams = {
  sqrtPriceX96: bigint;
  wrappedIsToken0: boolean;
  dec0: number;
  dec1: number;
};

/** Human USD (stable) per 1 whole wrapped native token from pool slot0. */
export function nativeUsdPerUnitFromPoolSpot(params: NativeUsdFromPoolParams): string | null {
  const spot = spotHuman1Per0Rational(params.sqrtPriceX96, params.dec0, params.dec1);
  if (!spot || spot.num <= 0n || spot.den <= 0n) return null;

  const { num, den } = params.wrappedIsToken0
    ? { num: spot.num, den: spot.den }
    : { num: spot.den, den: spot.num };

  const n = Number(num) / Number(den);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toFixed(8).replace(/\.?0+$/, "") || null;
}
