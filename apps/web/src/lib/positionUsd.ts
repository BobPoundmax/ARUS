import { resolveStableSide, stablecoinHumanEquivalent } from "@arus/domain";

export type WalletUsdBreakdown = {
  hasUsd: true;
  totalUsd: number;
  legAUsd: number;
  legBUsd: number;
} | {
  hasUsd: false;
};

function rationalToNumber(num: bigint, den: bigint): number | null {
  if (den === 0n) return null;
  const v = Number(num) / Number(den);
  return Number.isFinite(v) ? v : null;
}

/** Approximate USD value of wallet legs (stable-side pairs only). */
export function computeWalletUsdBreakdown(
  balanceAWei: bigint,
  balanceBWei: bigint,
  decA: number,
  decB: number,
  sqrtPriceX96: bigint,
  symA: string,
  symB: string,
  aIsToken0: boolean,
): WalletUsdBreakdown {
  const side = resolveStableSide(symA, symB);
  if (!side || sqrtPriceX96 <= 0n) return { hasUsd: false };

  const amount0 = aIsToken0 ? balanceAWei : balanceBWei;
  const amount1 = aIsToken0 ? balanceBWei : balanceAWei;
  const dec0 = aIsToken0 ? decA : decB;
  const dec1 = aIsToken0 ? decB : decA;

  const totalR = stablecoinHumanEquivalent(amount0, amount1, dec0, dec1, sqrtPriceX96, side);
  const totalUsd = totalR ? rationalToNumber(totalR.num, totalR.den) : null;
  if (totalUsd === null || totalUsd <= 0) return { hasUsd: false };

  const leg0Only = stablecoinHumanEquivalent(amount0, 0n, dec0, dec1, sqrtPriceX96, side);
  const leg1Only = stablecoinHumanEquivalent(0n, amount1, dec0, dec1, sqrtPriceX96, side);
  const leg0Usd = leg0Only ? rationalToNumber(leg0Only.num, leg0Only.den) : null;
  const leg1Usd = leg1Only ? rationalToNumber(leg1Only.num, leg1Only.den) : null;
  if (leg0Usd === null || leg1Usd === null) return { hasUsd: false };

  return {
    hasUsd: true,
    totalUsd,
    legAUsd: aIsToken0 ? leg0Usd : leg1Usd,
    legBUsd: aIsToken0 ? leg1Usd : leg0Usd,
  };
}

export function scaleBalancesToDepositUsd(
  balance0: bigint,
  balance1: bigint,
  totalUsd: number,
  depositUsd: number,
): { balance0: bigint; balance1: bigint } {
  if (totalUsd <= 0 || depositUsd <= 0) {
    return { balance0: 0n, balance1: 0n };
  }
  const ratioNum = BigInt(Math.max(0, Math.min(10000, Math.round((depositUsd / totalUsd) * 10000))));
  return {
    balance0: (balance0 * ratioNum) / 10000n,
    balance1: (balance1 * ratioNum) / 10000n,
  };
}

export function scaleBalancesToDepositPercent(
  balance0: bigint,
  balance1: bigint,
  depositPercent: number,
): { balance0: bigint; balance1: bigint } {
  const pct = BigInt(Math.max(0, Math.min(10000, Math.round(depositPercent * 100))));
  return {
    balance0: (balance0 * pct) / 10000n,
    balance1: (balance1 * pct) / 10000n,
  };
}

export function formatUsdNumber(value: number, language: string): string {
  const loc = language.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
  return new Intl.NumberFormat(loc, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(value);
}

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
