import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  type Chain,
  type PublicClient,
  type Transport,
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

function defaultPublicRpcs(chainId: number): string[] {
  const map: Record<number, string[]> = {
    1: ["https://eth.llamarpc.com"],
    8453: ["https://mainnet.base.org"],
    10: ["https://mainnet.optimism.io"],
    42161: ["https://arb1.arbitrum.io/rpc"],
    137: ["https://polygon-rpc.com"],
  };
  return map[chainId] ?? ["https://eth.llamarpc.com"];
}

export function getRpcUrls(chainId: number, env: Env): string[] {
  const key = `RPC_URL_${chainId}` as keyof Env;
  const raw = env[key] as string | undefined;
  const parsed = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
  return parsed.length > 0 ? parsed : defaultPublicRpcs(chainId);
}

/** @deprecated prefer getRpcUrls for fallback support. */
export function getRpcUrl(chainId: number, env: Env): string {
  return getRpcUrls(chainId, env)[0]!;
}

function makeTransport(chainId: number, env: Env): Transport {
  const urls = getRpcUrls(chainId, env);
  if (urls.length === 1) return http(urls[0]!);
  return fallback(urls.map((u) => http(u)));
}

export function getPublicClient(chainId: number, env: Env): PublicClient {
  const chain = getChain(chainId);
  const transport = makeTransport(chainId, env);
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
    transport: makeTransport(chainId, env),
  });
}
