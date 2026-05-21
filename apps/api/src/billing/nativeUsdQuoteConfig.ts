import type { TokenSymbol } from "@arus/contracts";

export type NativeUsdQuoteSource = "uniswap_pool" | "fallback" | "stable_native";

export type UniswapPoolQuoteConfig = {
  nativeSymbol: string;
  wrappedSymbol: TokenSymbol;
  stableSymbols: TokenSymbol[];
  feePreference: number[];
};

export type StableNativeQuoteConfig = {
  nativeSymbol: string;
  usdPerNative: "1";
};

export type NativeUsdQuoteConfig = UniswapPoolQuoteConfig | StableNativeQuoteConfig;

export function isStableNativeConfig(c: NativeUsdQuoteConfig): c is StableNativeQuoteConfig {
  return "usdPerNative" in c;
}

const ETH_CHAIN_IDS = [1, 8453, 42161, 10, 130, 143, 196] as const;

const DEFAULT_POOL_QUOTE: Omit<UniswapPoolQuoteConfig, "nativeSymbol"> = {
  wrappedSymbol: "WETH",
  stableSymbols: ["USDC", "USDT"],
  feePreference: [500, 3000],
};

function poolQuote(nativeSymbol: string): UniswapPoolQuoteConfig {
  return { nativeSymbol, ...DEFAULT_POOL_QUOTE };
}

const ethPoolQuotes = Object.fromEntries(
  ETH_CHAIN_IDS.map((id) => [id, poolQuote("ETH")]),
) as Record<number, UniswapPoolQuoteConfig>;

const QUOTE_BY_CHAIN: Record<number, NativeUsdQuoteConfig | undefined> = {
  ...ethPoolQuotes,
  137: poolQuote("POL"),
  56: undefined,
  100: { nativeSymbol: "xDAI", usdPerNative: "1" },
};

export function getNativeUsdQuoteConfig(chainId: number): NativeUsdQuoteConfig | undefined {
  return QUOTE_BY_CHAIN[chainId];
}
