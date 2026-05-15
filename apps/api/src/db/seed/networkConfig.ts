/**
 * Uniswap v3 deployment addresses per chain.
 * @see https://docs.uniswap.org/contracts/v3/deployments
 */

export type NetworkSeed = {
  chainId: number;
  name: string;
  nativeSymbol: string;
  sortOrder: number;
  enabled: boolean;
  factory?: `0x${string}`;
  nonfungiblePositionManager?: `0x${string}`;
  swapRouter02?: `0x${string}`;
  quoterV2?: `0x${string}`;
};

const MAINNET_STYLE = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" as const,
  nonfungiblePositionManager: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88" as const,
  swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45" as const,
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e" as const,
};

const BASE_STYLE = {
  factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD" as const,
  nonfungiblePositionManager: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1" as const,
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481" as const,
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a" as const,
};

/** BNB Smart Chain — Uniswap v3 BNB deployments. */
const BSC_STYLE = {
  factory: "0xdB1d100E94138AfF3D5611BB5c765bD172fA9323" as const,
  nonfungiblePositionManager: "0x7b8A01B39D58278b5de7e48b84C45bE9Efc94e8C" as const,
  swapRouter02: "0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506" as const,
  quoterV2: "0x9AA082Ca9Ae3E660269Cd00066E700D7e02f210" as const,
};

/** Monad — Uniswap v3 (CREATE2 mainnet-style periphery). */
const MONAD_STYLE = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" as const,
  nonfungiblePositionManager: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1" as const,
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481" as const,
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e" as const,
};

/** Unichain — OP-stack Uniswap deployment. */
const UNICHAIN_STYLE = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" as const,
  nonfungiblePositionManager: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1" as const,
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481" as const,
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a" as const,
};

/** X Layer — Uniswap v3. */
const XLAYER_STYLE = {
  factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" as const,
  nonfungiblePositionManager: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88" as const,
  swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45" as const,
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e" as const,
};

export const NETWORK_SEEDS: NetworkSeed[] = [
  { chainId: 1, name: "Ethereum", nativeSymbol: "ETH", sortOrder: 1, enabled: true, ...MAINNET_STYLE },
  { chainId: 8453, name: "Base", nativeSymbol: "ETH", sortOrder: 2, enabled: true, ...BASE_STYLE },
  {
    chainId: 42161,
    name: "Arbitrum One",
    nativeSymbol: "ETH",
    sortOrder: 3,
    enabled: true,
    ...MAINNET_STYLE,
  },
  { chainId: 56, name: "BSC", nativeSymbol: "BNB", sortOrder: 4, enabled: true, ...BSC_STYLE },
  { chainId: 137, name: "Polygon", nativeSymbol: "POL", sortOrder: 5, enabled: true, ...MAINNET_STYLE },
  { chainId: 143, name: "Monad", nativeSymbol: "MON", sortOrder: 6, enabled: true, ...MONAD_STYLE },
  { chainId: 130, name: "Unichain", nativeSymbol: "ETH", sortOrder: 7, enabled: true, ...UNICHAIN_STYLE },
  { chainId: 10, name: "OP Mainnet", nativeSymbol: "ETH", sortOrder: 8, enabled: true, ...MAINNET_STYLE },
  { chainId: 196, name: "X Layer", nativeSymbol: "OKB", sortOrder: 9, enabled: true, ...XLAYER_STYLE },
  {
    chainId: 100,
    name: "Gnosis",
    nativeSymbol: "xDAI",
    sortOrder: 10,
    enabled: false,
  },
];
