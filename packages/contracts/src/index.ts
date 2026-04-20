import { CHAIN_REGISTRY as _chains } from "./chains.js";

export type ChainMeta = { name: string; nativeSymbol: string };

export const CHAIN_REGISTRY: Record<string, ChainMeta> = _chains;

export const SUPPORTED_CHAIN_IDS = [1, 8453, 10, 42161, 137] as const;
export type SupportedChainId = (typeof SUPPORTED_CHAIN_IDS)[number];

export {
  getUniswapV3Addresses,
  UNISWAP_V3_ADDRESSES,
  type UniswapV3ChainAddresses,
} from "./uniswapV3.js";

export {
  TOKENS_BY_CHAIN,
  getTokens,
  getTokenBySymbol,
  type TokenInfo,
  type TokenSymbol,
} from "./tokens.js";

export {
  FEE_TIERS_BY_CHAIN_PAIR,
  pairKey,
  getFeeTiers,
  type FeeTier,
} from "./pools.js";
