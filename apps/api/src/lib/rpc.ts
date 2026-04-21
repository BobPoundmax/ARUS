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
    /** Official Base + extra public fallback (free tiers like 1rpc often rate-limit). */
    8453: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    10: ["https://mainnet.optimism.io"],
    42161: ["https://arb1.arbitrum.io/rpc"],
    137: ["https://polygon-rpc.com"],
  };
  return map[chainId] ?? ["https://eth.llamarpc.com"];
}

/**
 * RPC URLs for viem: env list first (primary), then built-in public fallbacks not already listed.
 * Ensures a single entry like `https://1rpc.io/base` is not the only transport when quotas hit.
 */
export function getRpcUrls(chainId: number, env: Env): string[] {
  const key = `RPC_URL_${chainId}` as keyof Env;
  const raw = env[key] as string | undefined;
  const parsed = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
  const defaults = defaultPublicRpcs(chainId);
  if (parsed.length === 0) return defaults;
  const seen = new Set(parsed);
  const merged = [...parsed];
  for (const u of defaults) {
    if (!seen.has(u)) {
      merged.push(u);
      seen.add(u);
    }
  }
  return merged;
}

/** @deprecated prefer getRpcUrls for fallback support. */
export function getRpcUrl(chainId: number, env: Env): string {
  return getRpcUrls(chainId, env)[0]!;
}

/** viem default HTTP timeout is 10s; Base public RPCs often exceed that on `eth_sendRawTransaction` under load. */
const JSON_RPC_HTTP_TIMEOUT_MS = 120_000;
const JSON_RPC_HTTP_RETRY_COUNT = 4;

function httpTransportForUrl(url: string) {
  return http(url, {
    timeout: JSON_RPC_HTTP_TIMEOUT_MS,
    retryCount: JSON_RPC_HTTP_RETRY_COUNT,
  });
}

function makeTransport(chainId: number, env: Env): Transport {
  const urls = getRpcUrls(chainId, env);
  if (urls.length === 1) return httpTransportForUrl(urls[0]!);
  return fallback(urls.map((u) => httpTransportForUrl(u)));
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
