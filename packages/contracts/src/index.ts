import { CHAIN_REGISTRY as _chains } from "./chains.js";

export type ChainMeta = { name: string; nativeSymbol: string };

export const CHAIN_REGISTRY: Record<string, ChainMeta> = _chains;

/** UI / billing order — must match `networks.sort_order` in DB. */
export const SUPPORTED_CHAIN_IDS = [1, 8453, 42161, 56, 137, 143, 130, 10, 196, 100] as const;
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
  isTokenSymbol,
  ALL_TOKEN_SYMBOLS,
  type TokenInfo,
  type TokenSymbol,
} from "./tokens.js";

export { STANDARD_UNISWAP_V3_FEE_TIERS, type FeeTier } from "./pools.js";

export { getRebalanceDelegateAddress } from "./delegation.js";
