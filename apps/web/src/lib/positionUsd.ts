import { resolveStableSide, stablecoinHumanEquivalent } from "@arus/domain";

/** Currency-format approximate USD for LP legs using pool sqrtPriceX96 and USDC/USDT ≈ $1. */
export function formatUsdApproxFromAmounts(
  amount0: bigint | null,
  amount1: bigint | null,
  dec0: number | null,
  dec1: number | null,
  sqrtPriceX96: bigint | null,
  sym0: string | null,
  sym1: string | null,
  language: string,
): string | null {
  if (
    amount0 === null ||
    amount1 === null ||
    dec0 === null ||
    dec1 === null ||
    sqrtPriceX96 === null ||
    sqrtPriceX96 <= 0n
  ) {
    return null;
  }
  const side = resolveStableSide(sym0, sym1);
  if (!side) return null;
  const r = stablecoinHumanEquivalent(amount0, amount1, dec0, dec1, sqrtPriceX96, side);
  if (!r || r.den === 0n) return null;
  const v = Number(r.num) / Number(r.den);
  if (!Number.isFinite(v)) return null;
  const loc = language.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
  return new Intl.NumberFormat(loc, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(v);
}
