/**
 * Token types and symbol constants. Runtime token lists come from the API registry (DB).
 */

export type TokenSymbol =
  | "WETH"
  | "WBTC"
  | "USDC"
  | "USDT"
  | "UNI"
  | "POL"
  | "MON"
  | "HYPE";

export const ALL_TOKEN_SYMBOLS = [
  "WBTC",
  "WETH",
  "USDC",
  "USDT",
  "UNI",
  "POL",
  "MON",
  "HYPE",
] as const satisfies readonly TokenSymbol[];

export type TokenInfo = {
  symbol: TokenSymbol;
  address: `0x${string}`;
  decimals: number;
  /** Optional UI label (e.g. show "BTC" for WBTC). */
  uiLabel?: string;
  tier?: "core" | "extended";
  sortOrder?: number;
};

/** @deprecated Runtime registry is in PostgreSQL; use API GET /registry/tokens. */
export const TOKENS_BY_CHAIN: Record<number, Partial<Record<TokenSymbol, TokenInfo>>> = {};

/** @deprecated Use API registry. */
export function getTokens(_chainId: number): TokenInfo[] {
  return [];
}

/** @deprecated Use API registry. */
export function getTokenBySymbol(_chainId: number, _symbol: TokenSymbol): TokenInfo | null {
  return null;
}

export function isTokenSymbol(s: string): s is TokenSymbol {
  return (ALL_TOKEN_SYMBOLS as readonly string[]).includes(s);
}
