import type { TokenSymbol } from "@arus/contracts";

export function sortTokenAddresses(
  a: `0x${string}`,
  b: `0x${string}`,
): [`0x${string}`, `0x${string}`] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

export function pairUiLabel(symbolA: TokenSymbol, symbolB: TokenSymbol): string {
  return `${symbolA}/${symbolB}`;
}

export function symbolPairKey(a: TokenSymbol, b: TokenSymbol): string {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `${x}:${y}`;
}

const ZERO_POOL = "0x0000000000000000000000000000000000000000";

export function isZeroPoolAddress(addr: string): boolean {
  return addr.toLowerCase() === ZERO_POOL.toLowerCase();
}
