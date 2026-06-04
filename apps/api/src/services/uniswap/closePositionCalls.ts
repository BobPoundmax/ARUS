import type { PositionOnchainSnapshot } from "./readPosition.js";
import {
  encodeBurnCalldata,
  encodeCollectCalldata,
  encodeDecreaseLiquidityCalldata,
} from "./calldata.js";

export type CloseEncodedCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
};

export function isPositionClearedForBurn(snap: PositionOnchainSnapshot): boolean {
  return (
    BigInt(snap.liquidity) === 0n &&
    BigInt(snap.tokensOwed0) === 0n &&
    BigInt(snap.tokensOwed1) === 0n
  );
}

function positionHasCollectable(snap: PositionOnchainSnapshot): boolean {
  if (BigInt(snap.tokensOwed0) > 0n || BigInt(snap.tokensOwed1) > 0n) return true;
  if (BigInt(snap.uncollectedFees0) > 0n || BigInt(snap.uncollectedFees1) > 0n) return true;
  return false;
}

/** Next exit step before burn, or null when on-chain snapshot is cleared for burn. */
export function buildNextCloseExitCall(
  chainId: number,
  tokenId: bigint,
  recipient: `0x${string}`,
  snap: PositionOnchainSnapshot,
): CloseEncodedCall | null {
  const liquidity = BigInt(snap.liquidity);
  if (liquidity > 0n) {
    return encodeDecreaseLiquidityCalldata(chainId, tokenId, liquidity, 0n, 0n);
  }
  if (positionHasCollectable(snap)) {
    return encodeCollectCalldata(chainId, tokenId, recipient);
  }
  return null;
}

/**
 * WC batch: decrease (if needed), collect once or twice when exit is non-trivial, then burn.
 * Uses a conservative double-collect after decrease — owed/fees may require two passes.
 */
export function buildPositionCloseCalls(
  chainId: number,
  tokenId: bigint,
  recipient: `0x${string}`,
  snap: PositionOnchainSnapshot,
): CloseEncodedCall[] {
  const calls: CloseEncodedCall[] = [];
  const initialLiq = BigInt(snap.liquidity);
  if (initialLiq > 0n) {
    calls.push(encodeDecreaseLiquidityCalldata(chainId, tokenId, initialLiq, 0n, 0n));
  }
  const needsDoubleCollect =
    initialLiq > 0n ||
    BigInt(snap.tokensOwed0) > 0n ||
    BigInt(snap.tokensOwed1) > 0n ||
    BigInt(snap.uncollectedFees0) > 0n ||
    BigInt(snap.uncollectedFees1) > 0n;
  calls.push(encodeCollectCalldata(chainId, tokenId, recipient));
  if (needsDoubleCollect) {
    calls.push(encodeCollectCalldata(chainId, tokenId, recipient));
  }
  calls.push(encodeBurnCalldata(chainId, tokenId));
  return calls;
}
