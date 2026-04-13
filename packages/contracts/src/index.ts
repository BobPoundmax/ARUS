import { CHAIN_REGISTRY as _chains } from "./chains";

export type ChainMeta = { name: string; nativeSymbol: string };

export const CHAIN_REGISTRY: Record<string, ChainMeta> = _chains;

export const SUPPORTED_CHAIN_IDS = [1, 8453, 10, 42161, 137] as const;
export type SupportedChainId = (typeof SUPPORTED_CHAIN_IDS)[number];
