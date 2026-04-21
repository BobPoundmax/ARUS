/**
 * Curated ERC-20 token registry for chains we render in the UI.
 * Addresses are canonical Uniswap token list / project-official deployments.
 *
 * When adding a token:
 * - Prefer native/official deployments over bridged wrappers.
 * - If a token has no canonical deployment on a chain, just omit it: the UI
 *   filters by what is present, so the dropdown will not show it for that chain.
 */

export type TokenSymbol = "WETH" | "WBTC" | "USDC" | "USDT";

export type TokenInfo = {
  symbol: TokenSymbol;
  address: `0x${string}`;
  decimals: number;
  /** Optional UI label (e.g. show "BTC" for WBTC). */
  uiLabel?: string;
};

/** Sorted stable order for UI dropdowns. */
const DEFAULT_SYMBOL_ORDER: TokenSymbol[] = ["WETH", "WBTC", "USDC", "USDT"];

export const TOKENS_BY_CHAIN: Record<number, Partial<Record<TokenSymbol, TokenInfo>>> = {
  // Ethereum mainnet.
  1: {
    WETH: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
    WBTC: {
      symbol: "WBTC",
      address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
      decimals: 8,
      uiLabel: "BTC",
    },
    USDC: { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
    USDT: { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
  },
  // Optimism.
  10: {
    WETH: { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    WBTC: {
      symbol: "WBTC",
      address: "0x68f180fcCe6836688e9084f035309E29Bf0A2095",
      decimals: 8,
      uiLabel: "BTC",
    },
    // Native (not bridged USDC.e) — Circle deployed 0x0b2C639c... in 2023.
    USDC: { symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
    USDT: { symbol: "USDT", address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", decimals: 6 },
  },
  // Arbitrum One.
  42161: {
    WETH: { symbol: "WETH", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", decimals: 18 },
    WBTC: {
      symbol: "WBTC",
      address: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",
      decimals: 8,
      uiLabel: "BTC",
    },
    // Native USDC (0xaf88...); USDC.e 0xFF970... is deliberately not listed.
    USDC: { symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
    USDT: { symbol: "USDT", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
  },
  // Polygon PoS.
  137: {
    WETH: { symbol: "WETH", address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", decimals: 18 },
    WBTC: {
      symbol: "WBTC",
      address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6",
      decimals: 8,
      uiLabel: "BTC",
    },
    // Native USDC (0x3c499c...); USDC.e 0x2791Bc... is deliberately not listed.
    USDC: { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
    USDT: { symbol: "USDT", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
  },
  // Base. Bridged WBTC (LayerZero OFT); USDT is Tether's native Base deployment.
  8453: {
    WETH: { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    WBTC: {
      symbol: "WBTC",
      address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c",
      decimals: 8,
      uiLabel: "BTC",
    },
    USDC: { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    USDT: { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6 },
  },
};

export function getTokens(chainId: number): TokenInfo[] {
  const entry = TOKENS_BY_CHAIN[chainId];
  if (!entry) return [];
  const out: TokenInfo[] = [];
  for (const symbol of DEFAULT_SYMBOL_ORDER) {
    const info = entry[symbol];
    if (info) out.push(info);
  }
  return out;
}

export function getTokenBySymbol(chainId: number, symbol: TokenSymbol): TokenInfo | null {
  const entry = TOKENS_BY_CHAIN[chainId];
  return entry?.[symbol] ?? null;
}
