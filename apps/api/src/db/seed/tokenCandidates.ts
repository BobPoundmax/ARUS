import type { TokenSymbol } from "@arus/contracts";

export type TokenCandidate = {
  symbol: TokenSymbol;
  address: `0x${string}`;
  decimals: number;
  sortOrder: number;
  tier: "core" | "extended";
  uiLabel?: string;
};

/** Core pair symbol pairs to probe (UI order, not token0/token1). */
export const CORE_PAIR_SYMBOLS: [TokenSymbol, TokenSymbol][] = [
  ["WBTC", "WETH"],
  ["WBTC", "USDC"],
  ["WBTC", "USDT"],
  ["WETH", "USDC"],
  ["WETH", "USDT"],
  ["USDC", "USDT"],
];

const eth = {
  WETH: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as const, decimals: 18 },
  WBTC: { address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as const, decimals: 8, uiLabel: "BTC" },
  USDC: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const, decimals: 6 },
  USDT: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const, decimals: 6 },
  UNI: { address: "0x1f9840a85d8aF7653a4501286a86A499b2A4B179" as const, decimals: 18 },
  HYPE: { address: "0x0D01dc9cbaefb952aCBbfaABEb69766c633A1A19" as const, decimals: 18 },
};

const opStackWeth = "0x4200000000000000000000000000000000000006" as const;

/** Per-chain token manifest (core always listed; extended probed pool-gated at seed). */
export const TOKEN_CANDIDATES_BY_CHAIN: Record<number, TokenCandidate[]> = {
  1: [
    { symbol: "WBTC", ...eth.WBTC, sortOrder: 1, tier: "core" },
    { symbol: "WETH", ...eth.WETH, sortOrder: 2, tier: "core" },
    { symbol: "USDC", ...eth.USDC, sortOrder: 3, tier: "core" },
    { symbol: "USDT", ...eth.USDT, sortOrder: 4, tier: "core" },
    { symbol: "UNI", ...eth.UNI, sortOrder: 5, tier: "extended" },
  ],
  8453: [
    { symbol: "WBTC", address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: opStackWeth, decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0x6fd9d7AD17242c41f7131D257212c54A0eFCC88", decimals: 18, sortOrder: 5, tier: "extended" },
    { symbol: "HYPE", address: "0x0D01dc9cbaefb952aCBbfaABEb69766c633A1A19", decimals: 18, sortOrder: 8, tier: "extended" },
  ],
  42161: [
    { symbol: "WBTC", address: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0xFa7F8980b0f1E64A2062791cc3bBCE1572E4008", decimals: 18, sortOrder: 5, tier: "extended" },
    { symbol: "HYPE", address: "0x0D01dc9cbaefb952aCBbfaABEb69766c633A1A19", decimals: 18, sortOrder: 8, tier: "extended" },
  ],
  56: [
    { symbol: "WBTC", address: "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", decimals: 18, sortOrder: 1, tier: "core", uiLabel: "BTCB" },
    { symbol: "WETH", address: "0x2170Ed0880ac9A755fd29B2688956BD959F03339", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x8AC76a51cc950d9852f326c6e7bde6b252a442d68", decimals: 18, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0xBf5140A22578168FD562DCcF235E5D43A02ce9B1", decimals: 18, sortOrder: 5, tier: "extended" },
  ],
  137: [
    { symbol: "WBTC", address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0xb33EaAd8d922BE3A8408F4bDc0bA6e6B0b0c0c0c", decimals: 18, sortOrder: 5, tier: "extended" },
    { symbol: "POL", address: "0x455e53CBB86018ac289B086C2cEe43f0Ae4df077", decimals: 18, sortOrder: 6, tier: "extended" },
  ],
  143: [
    { symbol: "WBTC", address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: "0x3bd359C11158EaBff34b8743257894B963Bc9610", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x754704Bc059F8C67012fEd69BC8A327aBd7fcAe6", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0x6748B27C6cb3eC45fa4960bc4e7CD0eAf9898aC3", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "MON", address: "0x3bd359C11158EaBff34b8743257894B963Bc9610", decimals: 18, sortOrder: 7, tier: "extended" },
    { symbol: "UNI", address: "0x8f19eC69FDD848ff8B9e94F1e9e6B7a5C9F8d2F1", decimals: 18, sortOrder: 5, tier: "extended" },
  ],
  130: [
    { symbol: "WBTC", address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: opStackWeth, decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x078D782b760474a361dDA0AF3839290b0EF57AD6", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0x9151434b16b9763a9B40294fC9b33A3F7D4D6e9F", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0x8f1875311967e177C42A3b60d905Cc4a86a61d39", decimals: 18, sortOrder: 5, tier: "extended" },
  ],
  10: [
    { symbol: "WBTC", address: "0x68f180fcCe6836688e9084f035309E29Bf0A2095", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: opStackWeth, decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0x6fd9d7AD17242c41f7131D257212c54A0eFCC88", decimals: 18, sortOrder: 5, tier: "extended" },
  ],
  196: [
    { symbol: "WBTC", address: "0x5a77f1443D16ee5761d310e38b62f77f726bC9c2", decimals: 8, sortOrder: 1, tier: "core", uiLabel: "BTC" },
    { symbol: "WETH", address: "0x5A77f1443D16eE5761d310e38b62f77f726bC9c2", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0x74b7F16137A65367Ba012C0bEaC0D8A016677f24", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6, sortOrder: 4, tier: "core" },
    { symbol: "UNI", address: "0x8f1875311967e177C42A3b60d905Cc4a86a61d39", decimals: 18, sortOrder: 5, tier: "extended" },
  ],
  100: [
    { symbol: "WETH", address: "0xe91D153E0b41518A2Ce8Dd3AdB1dF1e4e3D0Fd02", decimals: 18, sortOrder: 2, tier: "core" },
    { symbol: "USDC", address: "0xDDAfbb505ad214D4bE80fe0000000000000000001", decimals: 6, sortOrder: 3, tier: "core" },
    { symbol: "USDT", address: "0x4ECaBa5870353805a9F068101A40E0f070edA877", decimals: 6, sortOrder: 4, tier: "core" },
  ],
};

export const EXTENDED_SYMBOLS = ["UNI", "POL", "MON", "HYPE"] as const satisfies readonly TokenSymbol[];
