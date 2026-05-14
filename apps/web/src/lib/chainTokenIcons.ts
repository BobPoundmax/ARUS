import { SUPPORTED_CHAIN_IDS, type TokenSymbol } from "@arus/contracts";

const SUPPORTED = new Set<number>(SUPPORTED_CHAIN_IDS as readonly number[]);

const TOKEN_SYMBOLS = new Set<string>(["WETH", "WBTC", "USDC", "USDT"]);

export function chainIconUrl(chainId: number): string | null {
  if (!SUPPORTED.has(chainId)) return null;
  return `/icons/chains/${chainId}.svg`;
}

export function tokenIconUrl(symbol: TokenSymbol | string): string | null {
  const s = String(symbol).toUpperCase();
  if (!TOKEN_SYMBOLS.has(s)) return null;
  return `/icons/tokens/${s}.svg`;
}

export function isCuratedTokenSymbol(symbol: string | null | undefined): symbol is TokenSymbol {
  if (!symbol) return false;
  return TOKEN_SYMBOLS.has(symbol.toUpperCase());
}
