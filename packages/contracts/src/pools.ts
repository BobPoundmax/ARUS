/**
 * Uniswap v3 standard fee tiers (hundredths of a bip).
 * Which tiers exist for a given token pair is resolved on-chain via Factory.getPool.
 */

export type FeeTier = 100 | 500 | 3000 | 10000;

/** Standard tiers to probe when discovering pools (0.01%, 0.05%, 0.3%, 1%). */
export const STANDARD_UNISWAP_V3_FEE_TIERS = [100, 500, 3000, 10000] as const satisfies readonly FeeTier[];
