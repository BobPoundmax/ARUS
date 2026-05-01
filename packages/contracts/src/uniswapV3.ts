/**
 * Uniswap v3 deployment addresses per chain.
 * Sources: @uniswap/sdk-core CHAIN_TO_ADDRESSES_MAP (Ethereum/Optimism/Arbitrum/Polygon share defaults; Base has its own factory/NPM).
 */
export type UniswapV3ChainAddresses = {
  factory: `0x${string}`;
  nonfungiblePositionManager: `0x${string}`;
  swapRouter02: `0x${string}`;
  /** QuoterV2 (periphery lens) — same address on Ethereum, Optimism, Arbitrum One, Polygon via CREATE2. */
  quoterV2: `0x${string}`;
};

/** Same factory + NPM as Ethereum mainnet defaults (Optimism, Arbitrum One, Polygon). */
const DEFAULT_MAINNET_STYLE: UniswapV3ChainAddresses = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
  nonfungiblePositionManager: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
  swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
};

/** Base (8453) — distinct factory / NPM (Uniswap sdk-core BASE_ADDRESSES). */
const BASE: UniswapV3ChainAddresses = {
  factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
  nonfungiblePositionManager: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1",
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
};

export const UNISWAP_V3_ADDRESSES: Record<number, UniswapV3ChainAddresses> = {
  1: DEFAULT_MAINNET_STYLE,
  10: DEFAULT_MAINNET_STYLE,
  42161: DEFAULT_MAINNET_STYLE,
  137: DEFAULT_MAINNET_STYLE,
  8453: BASE,
};

export function getUniswapV3Addresses(chainId: number): UniswapV3ChainAddresses {
  const a = UNISWAP_V3_ADDRESSES[chainId];
  if (!a) {
    throw new Error(`unsupported_chain_for_uniswap:${chainId}`);
  }
  return a;
}
