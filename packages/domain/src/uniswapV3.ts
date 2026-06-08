import { spotHuman1Per0Rational } from "./positionStableUsd.js";

/** Uniswap v3 tick bounds (TickMath). */
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

export type PriceDisplay = {
  valueStr: string;
  quoteSymbol: string;
  baseSymbol: string;
  num: bigint;
  den: bigint;
};

const Q96 = 1n << 96n;
const UINT256_MAX = (1n << 256n) - 1n;

/**
 * BigInt port of Uniswap V3 TickMath.getSqrtRatioAtTick. Returns sqrt(1.0001^tick) * 2^96.
 */
export function getSqrtRatioAtTick(tick: number): bigint {
  const absTick = BigInt(Math.abs(tick));
  let ratio =
    (absTick & 0x1n) !== 0n
      ? 0xfffcb933bd6fad37aa2d162d1a594001n
      : 0x100000000000000000000000000000000n;
  if ((absTick & 0x2n) !== 0n) ratio = (ratio * 0xfff97272373d413259a46990580e213an) >> 128n;
  if ((absTick & 0x4n) !== 0n) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdccn) >> 128n;
  if ((absTick & 0x8n) !== 0n) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0n) >> 128n;
  if ((absTick & 0x10n) !== 0n) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644n) >> 128n;
  if ((absTick & 0x20n) !== 0n) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0n) >> 128n;
  if ((absTick & 0x40n) !== 0n) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861n) >> 128n;
  if ((absTick & 0x80n) !== 0n) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053n) >> 128n;
  if ((absTick & 0x100n) !== 0n) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4n) >> 128n;
  if ((absTick & 0x200n) !== 0n) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54n) >> 128n;
  if ((absTick & 0x400n) !== 0n) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3n) >> 128n;
  if ((absTick & 0x800n) !== 0n) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9n) >> 128n;
  if ((absTick & 0x1000n) !== 0n) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825n) >> 128n;
  if ((absTick & 0x2000n) !== 0n) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5n) >> 128n;
  if ((absTick & 0x4000n) !== 0n) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7n) >> 128n;
  if ((absTick & 0x8000n) !== 0n) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6n) >> 128n;
  if ((absTick & 0x10000n) !== 0n) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9n) >> 128n;
  if ((absTick & 0x20000n) !== 0n) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604n) >> 128n;
  if ((absTick & 0x40000n) !== 0n) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98n) >> 128n;
  if ((absTick & 0x80000n) !== 0n) ratio = (ratio * 0x48a170391f7dc42444e8fa2n) >> 128n;

  if (tick > 0) ratio = UINT256_MAX / ratio;

  const shift = ratio >> 32n;
  return ratio % (1n << 32n) === 0n ? shift : shift + 1n;
}

const MAX_UINT128 = (1n << 128n) - 1n;

function mulDivFloor(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  return (a * b) / denominator;
}

function toUint128(x: bigint): bigint {
  if (x <= 0n) return 0n;
  if (x > MAX_UINT128) return MAX_UINT128;
  return x;
}

/** Uniswap V3 LiquidityAmounts.getLiquidityForAmount0 (sorted sqrt lower < upper). */
function getLiquidityForAmount0Sorted(sqrtLower: bigint, sqrtUpper: bigint, amount0: bigint): bigint {
  if (sqrtUpper <= sqrtLower || amount0 === 0n) return 0n;
  const intermediate = mulDivFloor(sqrtLower, sqrtUpper, Q96);
  return toUint128(mulDivFloor(amount0, intermediate, sqrtUpper - sqrtLower));
}

/** Uniswap V3 LiquidityAmounts.getLiquidityForAmount1 (sorted sqrt lower < upper). */
function getLiquidityForAmount1Sorted(sqrtLower: bigint, sqrtUpper: bigint, amount1: bigint): bigint {
  if (sqrtUpper <= sqrtLower || amount1 === 0n) return 0n;
  return toUint128(mulDivFloor(amount1, Q96, sqrtUpper - sqrtLower));
}

/**
 * Maximum liquidity for given token amounts at the current price and range.
 * Mirrors Uniswap V3 LiquidityAmounts.getLiquidityForAmounts.
 */
export function getLiquidityForAmounts(
  sqrtRatioX96: bigint,
  sqrtRatioAX96: bigint,
  sqrtRatioBX96: bigint,
  amount0: bigint,
  amount1: bigint,
): bigint {
  let sqrtA = sqrtRatioAX96;
  let sqrtB = sqrtRatioBX96;
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];

  if (sqrtRatioX96 <= sqrtA) {
    return getLiquidityForAmount0Sorted(sqrtA, sqrtB, amount0);
  }
  if (sqrtRatioX96 < sqrtB) {
    const l0 = getLiquidityForAmount0Sorted(sqrtRatioX96, sqrtB, amount0);
    const l1 = getLiquidityForAmount1Sorted(sqrtA, sqrtRatioX96, amount1);
    return l0 < l1 ? l0 : l1;
  }
  return getLiquidityForAmount1Sorted(sqrtA, sqrtB, amount1);
}

function getAmount0ForLiquidity(sqrtA: bigint, sqrtB: bigint, liquidity: bigint): bigint {
  const [a, b] = sqrtA > sqrtB ? [sqrtB, sqrtA] : [sqrtA, sqrtB];
  if (a === 0n) return 0n;
  return (liquidity * Q96 * (b - a)) / b / a;
}

function getAmount1ForLiquidity(sqrtA: bigint, sqrtB: bigint, liquidity: bigint): bigint {
  const [a, b] = sqrtA > sqrtB ? [sqrtB, sqrtA] : [sqrtA, sqrtB];
  return (liquidity * (b - a)) / Q96;
}

/**
 * Amounts of token0/token1 currently locked in a v3 position, given the pool price and range ticks.
 * Mirrors Uniswap V3 LiquidityAmounts.getAmountsForLiquidity.
 */
export function getAmountsForLiquidity(
  sqrtPriceX96: bigint,
  tickLower: number,
  tickUpper: number,
  liquidity: bigint,
): { amount0: bigint; amount1: bigint } {
  if (liquidity === 0n) return { amount0: 0n, amount1: 0n };
  const sqrtLowerRaw = getSqrtRatioAtTick(tickLower);
  const sqrtUpperRaw = getSqrtRatioAtTick(tickUpper);
  const [sqrtLower, sqrtUpper] =
    sqrtLowerRaw > sqrtUpperRaw ? [sqrtUpperRaw, sqrtLowerRaw] : [sqrtLowerRaw, sqrtUpperRaw];
  if (sqrtPriceX96 <= sqrtLower) {
    return { amount0: getAmount0ForLiquidity(sqrtLower, sqrtUpper, liquidity), amount1: 0n };
  }
  if (sqrtPriceX96 < sqrtUpper) {
    return {
      amount0: getAmount0ForLiquidity(sqrtPriceX96, sqrtUpper, liquidity),
      amount1: getAmount1ForLiquidity(sqrtLower, sqrtPriceX96, liquidity),
    };
  }
  return { amount0: 0n, amount1: getAmount1ForLiquidity(sqrtLower, sqrtUpper, liquidity) };
}

const Q192 = 1n << 192n;

function rationalToTrimmedDecimalString(num: bigint, den: bigint, maxFracDigits: number): string | null {
  if (den === 0n) return null;
  const negative = num < 0n;
  let n = negative ? -num : num;
  const d = den;
  let whole = n / d;
  let rem = n % d;
  if (rem === 0n) return `${negative ? "-" : ""}${whole.toString()}`;
  let frac = "";
  let i = 0;
  while (rem > 0n && i < maxFracDigits) {
    rem *= 10n;
    const digit = rem / d;
    frac += digit.toString();
    rem %= d;
    i += 1;
  }
  frac = frac.replace(/0+$/, "");
  if (frac.length === 0) return `${negative ? "-" : ""}${whole.toString()}`;
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

function validateDecimals(decimalsToken0: number, decimalsToken1: number): boolean {
  return (
    decimalsToken0 >= 0 &&
    decimalsToken1 >= 0 &&
    decimalsToken0 <= 255 &&
    decimalsToken1 <= 255
  );
}

/**
 * Human-readable price from token1/token0 rational (decimal-adjusted), with Uniswap-style "QUOTE / BASE" labeling.
 */
export function priceDisplayFromRational(
  rawNum: bigint,
  rawDen: bigint,
  symbol0: string,
  symbol1: string,
): PriceDisplay | null {
  if (rawDen === 0n || rawNum === 0n) return null;

  let num = rawNum;
  let den = rawDen;
  let quoteSymbol = symbol1;
  let baseSymbol = symbol0;
  if (num < den) {
    const t = num;
    num = den;
    den = t;
    quoteSymbol = symbol0;
    baseSymbol = symbol1;
  }

  const valueStr = rationalToTrimmedDecimalString(num, den, 8);
  if (valueStr === null) return null;
  return { valueStr, quoteSymbol, baseSymbol, num, den };
}

/**
 * Human-readable price at tick: token1 per token0, adjusted for decimals.
 */
export function priceDisplayAtTick(
  tick: number,
  decimalsToken0: number,
  decimalsToken1: number,
  symbol0: string,
  symbol1: string,
): PriceDisplay | null {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) return null;
  if (!validateDecimals(decimalsToken0, decimalsToken1)) return null;

  const sqrt = getSqrtRatioAtTick(tick);
  const rawNum = sqrt * sqrt * 10n ** BigInt(decimalsToken0);
  const rawDen = Q192 * 10n ** BigInt(decimalsToken1);
  return priceDisplayFromRational(rawNum, rawDen, symbol0, symbol1);
}

/**
 * Human-readable pool price from slot0 sqrtPriceX96 (same convention as priceDisplayAtTick).
 */
export function priceDisplayAtSqrtPriceX96(
  sqrtPriceX96: bigint,
  decimalsToken0: number,
  decimalsToken1: number,
  symbol0: string,
  symbol1: string,
): PriceDisplay | null {
  if (!validateDecimals(decimalsToken0, decimalsToken1)) return null;
  const spot = spotHuman1Per0Rational(sqrtPriceX96, decimalsToken0, decimalsToken1);
  if (!spot) return null;
  return priceDisplayFromRational(spot.num, spot.den, symbol0, symbol1);
}

/** Invert quote/base (reciprocal price). */
export function invertPriceDisplay(display: PriceDisplay): PriceDisplay | null {
  const valueStr = rationalToTrimmedDecimalString(display.den, display.num, 8);
  if (valueStr === null) return null;
  return {
    valueStr,
    quoteSymbol: display.baseSymbol,
    baseSymbol: display.quoteSymbol,
    num: display.den,
    den: display.num,
  };
}

export type PriceMarkerResult = {
  /** Clamped 0–100 for bar placement. */
  position: number;
  /** True when raw fraction is outside [0, 100]. */
  outOfRange: boolean;
};

/** Bar marker position between tickLower and tickUpper prices (same quote orientation). */
export function priceMarkerPercent(
  priceLo: PriceDisplay,
  priceHi: PriceDisplay,
  priceCurrent: PriceDisplay,
): PriceMarkerResult | null {
  const raw = priceToScalePercent(priceLo, priceHi, priceCurrent);
  if (raw === null) return null;
  const outOfRange = raw < 0 || raw > 100;
  return {
    position: Math.min(100, Math.max(0, raw)),
    outOfRange,
  };
}

/** Unclamped 0–100 scale percent for a price between scale endpoints (same quote orientation). */
export function priceToScalePercent(
  priceLo: PriceDisplay,
  priceHi: PriceDisplay,
  price: PriceDisplay,
): number | null {
  const lo = Number(priceLo.valueStr);
  const hi = Number(priceHi.valueStr);
  const cur = Number(price.valueStr);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(cur)) return null;
  if (lo === hi) return 50;
  return ((cur - lo) / (hi - lo)) * 100;
}

export type RangeBarZoneSegment = {
  left: number;
  width: number;
};

export type RangeBarBufferLayout = {
  outsideLeft: RangeBarZoneSegment;
  insideLeft: RangeBarZoneSegment;
  insideRight: RangeBarZoneSegment;
  outsideRight: RangeBarZoneSegment;
  boundaryMarksPct: number[];
  rangeStartPct: number;
  rangeEndPct: number;
  coreLeft: number;
  coreWidth: number;
  scalePriceLo: PriceDisplay;
  scalePriceHi: PriceDisplay;
};

export type ComputeRangeBarBufferLayoutParams = {
  tickLower: number;
  tickUpper: number;
  bufferTicks: number;
  decimals0: number;
  decimals1: number;
  symbol0: string;
  symbol1: string;
  quoteInverted?: boolean;
};

function displayAtTickWithInvert(
  tick: number,
  decimals0: number,
  decimals1: number,
  symbol0: string,
  symbol1: string,
  quoteInverted: boolean,
): PriceDisplay | null {
  const display = priceDisplayAtTick(tick, decimals0, decimals1, symbol0, symbol1);
  if (!display) return null;
  if (!quoteInverted) return display;
  return invertPriceDisplay(display);
}

function pctOnScale(
  tick: number,
  scaleLo: PriceDisplay,
  scaleHi: PriceDisplay,
  decimals0: number,
  decimals1: number,
  symbol0: string,
  symbol1: string,
  quoteInverted: boolean,
): number | null {
  const price = displayAtTickWithInvert(tick, decimals0, decimals1, symbol0, symbol1, quoteInverted);
  if (!price) return null;
  return priceToScalePercent(scaleLo, scaleHi, price);
}

function segment(left: number, right: number): RangeBarZoneSegment {
  const clampedLeft = Math.max(0, Math.min(100, left));
  const clampedRight = Math.max(0, Math.min(100, right));
  return {
    left: clampedLeft,
    width: Math.max(0, clampedRight - clampedLeft),
  };
}

/**
 * Buffer zone geometry for the extended position range bar
 * (scale: tickLower - bufferTicks … tickUpper + bufferTicks, price-linear).
 */
export function computeRangeBarBufferLayout(
  params: ComputeRangeBarBufferLayoutParams,
): RangeBarBufferLayout | null {
  const bufferTicks = Math.trunc(params.bufferTicks);
  if (bufferTicks <= 0) return null;
  if (!Number.isInteger(params.tickLower) || !Number.isInteger(params.tickUpper)) return null;
  if (params.tickLower >= params.tickUpper) return null;

  const quoteInverted = params.quoteInverted ?? false;
  const scaleStartTick = params.tickLower - bufferTicks;
  const scaleEndTick = params.tickUpper + bufferTicks;

  const scalePriceLo = displayAtTickWithInvert(
    scaleStartTick,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  const scalePriceHi = displayAtTickWithInvert(
    scaleEndTick,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  if (!scalePriceLo || !scalePriceHi) return null;

  const rangeStartPct = pctOnScale(
    params.tickLower,
    scalePriceLo,
    scalePriceHi,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  const rangeEndPct = pctOnScale(
    params.tickUpper,
    scalePriceLo,
    scalePriceHi,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  const insideLeftEndPct = pctOnScale(
    params.tickLower + bufferTicks,
    scalePriceLo,
    scalePriceHi,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  const insideRightStartPct = pctOnScale(
    params.tickUpper - bufferTicks,
    scalePriceLo,
    scalePriceHi,
    params.decimals0,
    params.decimals1,
    params.symbol0,
    params.symbol1,
    quoteInverted,
  );
  if (
    rangeStartPct === null ||
    rangeEndPct === null ||
    insideLeftEndPct === null ||
    insideRightStartPct === null
  ) {
    return null;
  }

  const coreLeft = Math.max(rangeStartPct, Math.min(insideLeftEndPct, insideRightStartPct));
  const coreRight = Math.min(rangeEndPct, Math.max(insideLeftEndPct, insideRightStartPct));

  return {
    outsideLeft: segment(0, rangeStartPct),
    insideLeft: segment(rangeStartPct, insideLeftEndPct),
    insideRight: segment(insideRightStartPct, rangeEndPct),
    outsideRight: segment(rangeEndPct, 100),
    boundaryMarksPct: [rangeStartPct, insideLeftEndPct, insideRightStartPct, rangeEndPct],
    rangeStartPct,
    rangeEndPct,
    coreLeft,
    coreWidth: Math.max(0, coreRight - coreLeft),
    scalePriceLo,
    scalePriceHi,
  };
}
