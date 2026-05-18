import {
  resolveStableSide,
  stablecoinHumanEquivalent,
  type StableSide,
} from "./positionStableUsd.js";

export type DelegationSpendCapsInput = {
  amount0: bigint;
  amount1: bigint;
  sqrtPriceX96: bigint;
  dec0: number;
  dec1: number;
  symbol0: string | null;
  symbol1: string | null;
};

export type DelegationSpendCapsResult = {
  stableSide: StableSide;
  /** Total position value in human stable units (num/den). */
  positionValue: { num: bigint; den: bigint };
  /** 4× position value in human stable units. */
  capValue: { num: bigint; den: bigint };
  maxSpend0: bigint;
  maxSpend1: bigint;
};

function bigintFromUnknown(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && v.trim().length > 0) {
    try {
      return BigInt(v.trim());
    } catch {
      return 0n;
    }
  }
  return 0n;
}

/** Read principal amounts from a syncSnapshot-like record (fees excluded). */
export function principalAmountsFromSyncSnapshot(sync: Record<string, unknown>): {
  amount0: bigint;
  amount1: bigint;
} {
  return {
    amount0: bigintFromUnknown(sync.amount0),
    amount1: bigintFromUnknown(sync.amount1),
  };
}

/** Convert human stable rational cap into token wei (round up). */
function capValueToTokenWei(
  capValue: { num: bigint; den: bigint },
  stableSide: StableSide,
  targetSide: "token0" | "token1",
  dec0: number,
  dec1: number,
  sqrtPriceX96: bigint,
): bigint | null {
  if (capValue.den === 0n) return null;
  const spotNum = sqrtPriceX96 * sqrtPriceX96 * 10n ** BigInt(dec0);
  const spotDen = (1n << 192n) * 10n ** BigInt(dec1);
  if (spotDen === 0n || spotNum === 0n) return null;

  const d0 = 10n ** BigInt(dec0);
  const d1 = 10n ** BigInt(dec1);

  // cap in human stable; express as wei of target token.
  if (stableSide === "token1") {
    if (targetSide === "token1") {
      return (capValue.num * d1 + capValue.den - 1n) / capValue.den;
    }
    // stable is token1: capUsd = capValue; token0 wei = capUsd / (token1 per token0) * 10^dec0
    const num = capValue.num * spotDen * d0;
    const den = capValue.den * spotNum;
    return den === 0n ? null : (num + den - 1n) / den;
  }

  // stable is token0
  if (targetSide === "token0") {
    return (capValue.num * d0 + capValue.den - 1n) / capValue.den;
  }
  const num = capValue.num * spotNum * d1;
  const den = capValue.den * spotDen;
  return den === 0n ? null : (num + den - 1n) / den;
}

/**
 * Delegation spend caps: 4× total open-position value, expressed in each pool token (wei).
 * Fees are not included — use principal only from sync snapshot.
 */
export function computeDelegationSpendCaps(input: DelegationSpendCapsInput): DelegationSpendCapsResult | null {
  const stableSide = resolveStableSide(input.symbol0, input.symbol1);
  if (!stableSide) return null;

  const positionValue = stablecoinHumanEquivalent(
    input.amount0,
    input.amount1,
    input.dec0,
    input.dec1,
    input.sqrtPriceX96,
    stableSide,
  );
  if (!positionValue || positionValue.den === 0n) return null;

  const capValue = { num: positionValue.num * 4n, den: positionValue.den };

  const maxSpend0 = capValueToTokenWei(
    capValue,
    stableSide,
    "token0",
    input.dec0,
    input.dec1,
    input.sqrtPriceX96,
  );
  const maxSpend1 = capValueToTokenWei(
    capValue,
    stableSide,
    "token1",
    input.dec0,
    input.dec1,
    input.sqrtPriceX96,
  );
  if (maxSpend0 === null || maxSpend1 === null) return null;
  if (maxSpend0 <= 0n && maxSpend1 <= 0n) return null;

  return {
    stableSide,
    positionValue,
    capValue,
    maxSpend0,
    maxSpend1,
  };
}

export function delegationCapsFromSyncSnapshot(
  sync: Record<string, unknown>,
  meta: { symbol0: string | null; symbol1: string | null; dec0: number; dec1: number },
): DelegationSpendCapsResult | null {
  const { amount0, amount1 } = principalAmountsFromSyncSnapshot(sync);
  const sqrtPriceX96 = bigintFromUnknown(sync.sqrtPriceX96);
  if (sqrtPriceX96 <= 0n) return null;
  return computeDelegationSpendCaps({
    amount0,
    amount1,
    sqrtPriceX96,
    dec0: meta.dec0,
    dec1: meta.dec1,
    symbol0: meta.symbol0,
    symbol1: meta.symbol1,
  });
}
