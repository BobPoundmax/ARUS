/**
 * Uniswap v3 deployment addresses per chain.
 * Runtime source of truth is `networks` in PostgreSQL; this map is fallback for tests/tools.
 */
export type UniswapV3ChainAddresses = {
  factory: `0x${string}`;
  nonfungiblePositionManager: `0x${string}`;
  swapRouter02: `0x${string}`;
  quoterV2: `0x${string}`;
};

const MAINNET_STYLE: UniswapV3ChainAddresses = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
  nonfungiblePositionManager: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
  swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
};

const BASE: UniswapV3ChainAddresses = {
  factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
  nonfungiblePositionManager: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1",
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
};

const BSC: UniswapV3ChainAddresses = {
  factory: "0xdB1d100E94138AfF3D5611BB5c765bD172fA9323",
  nonfungiblePositionManager: "0x7b8A01B39D58278b5de7e48b84C45bE9Efc94e8C",
  swapRouter02: "0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506",
  quoterV2: "0x9AA082Ca9Ae3E660269Cd00066E700D7e02f210",
};

export const UNISWAP_V3_ADDRESSES: Record<number, UniswapV3ChainAddresses> = {
  1: MAINNET_STYLE,
  10: MAINNET_STYLE,
  42161: MAINNET_STYLE,
  137: MAINNET_STYLE,
  8453: BASE,
  56: BSC,
  143: BASE,
  130: BASE,
  196: MAINNET_STYLE,
};

export function getUniswapV3Addresses(chainId: number): UniswapV3ChainAddresses {
  const a = UNISWAP_V3_ADDRESSES[chainId];
  if (!a) {
    throw new Error(`unsupported_chain_for_uniswap:${chainId}`);
  }
  return a;
}
