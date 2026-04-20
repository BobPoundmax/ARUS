/**
 * Curated Uniswap v3 fee tiers per chain and (unordered) token pair.
 *
 * This is intentionally a whitelist, not an RPC probe: listing a tier here
 * says "we expect a pool with meaningful liquidity to exist on this chain".
 * The chain itself is the source of truth at mint time — if curation is
 * wrong for a given pair, prepare/mint will fail fast with a clear error.
 */

import type { TokenSymbol } from "./tokens.js";

export type FeeTier = 100 | 500 | 3000 | 10000;

/** Canonical, alpha-sorted key used in FEE_TIERS_BY_CHAIN_PAIR. */
export function pairKey(a: TokenSymbol, b: TokenSymbol): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Per chain, per alpha-sorted pair: curated fee tiers with known liquidity.
 * Keep tight: a missing tier is harmless (user picks another), while listing
 * a non-existent pool leads to a confusing revert at mint time.
 */
export const FEE_TIERS_BY_CHAIN_PAIR: Record<number, Record<string, FeeTier[]>> = {
  // Ethereum.
  1: {
    "USDC|WETH": [500, 3000],
    "USDT|WETH": [500, 3000],
    "WBTC|WETH": [500, 3000],
    "USDC|USDT": [100, 500],
    "USDC|WBTC": [3000],
    "USDT|WBTC": [3000],
  },
  // Optimism.
  10: {
    "USDC|WETH": [500, 3000],
    "USDT|WETH": [3000],
    "WBTC|WETH": [500, 3000],
    "USDC|USDT": [100],
    "USDC|WBTC": [3000],
  },
  // Arbitrum One.
  42161: {
    "USDC|WETH": [500, 3000],
    "USDT|WETH": [500, 3000],
    "WBTC|WETH": [500, 3000],
    "USDC|USDT": [100],
    "USDC|WBTC": [3000],
  },
  // Polygon PoS.
  137: {
    "USDC|WETH": [500, 3000],
    "USDT|WETH": [500, 3000],
    "WBTC|WETH": [500, 3000],
    "USDC|USDT": [100],
    "USDC|WBTC": [3000],
  },
  // Base.
  8453: {
    "USDC|WETH": [500, 3000],
    "USDC|USDT": [100],
    "WBTC|WETH": [500, 3000],
    "USDC|WBTC": [3000],
    "USDT|WBTC": [3000],
  },
};

export function getFeeTiers(chainId: number, a: TokenSymbol, b: TokenSymbol): FeeTier[] {
  if (a === b) return [];
  const entry = FEE_TIERS_BY_CHAIN_PAIR[chainId];
  if (!entry) return [];
  return entry[pairKey(a, b)] ?? [];
}
