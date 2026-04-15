import {
  createPublicClient,
  createWalletClient,
  http,
  type Chain,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum, base, mainnet, optimism, polygon } from "viem/chains";
import type { Env } from "./env.js";

const CHAINS: Record<number, Chain> = {
  1: mainnet,
  8453: base,
  10: optimism,
  42161: arbitrum,
  137: polygon,
};

export function getChain(chainId: number): Chain | undefined {
  return CHAINS[chainId];
}

function defaultPublicRpc(chainId: number): string {
  const map: Record<number, string> = {
    1: "https://eth.llamarpc.com",
    8453: "https://mainnet.base.org",
    10: "https://mainnet.optimism.io",
    42161: "https://arb1.arbitrum.io/rpc",
    137: "https://polygon-rpc.com",
  };
  return map[chainId] ?? "https://eth.llamarpc.com";
}

export function getRpcUrl(chainId: number, env: Env): string {
  const key = `RPC_URL_${chainId}` as keyof Env;
  return (env[key] as string | undefined) ?? defaultPublicRpc(chainId);
}

export function getPublicClient(chainId: number, env: Env): PublicClient {
  const chain = getChain(chainId);
  const transport = http(getRpcUrl(chainId, env));
  if (chain) {
    return createPublicClient({ chain, transport });
  }
  return createPublicClient({ transport });
}

export function getWalletClient(
  chainId: number,
  env: Env,
  privateKey: `0x${string}`,
): WalletClient {
  const chain = getChain(chainId);
  if (!chain) {
    throw new Error("unsupported_chain");
  }
  const account = privateKeyToAccount(privateKey);
  return createWalletClient({
    account,
    chain,
    transport: http(getRpcUrl(chainId, env)),
  });
}
