import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  http,
  type Chain,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum, base, bsc, gnosis, mainnet, optimism, polygon } from "viem/chains";
import type { Env } from "./env.js";

const monad = defineChain({
  id: 143,
  name: "Monad",
  nativeCurrency: { name: "Monad", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.monad.xyz"] } },
});

const unichain = defineChain({
  id: 130,
  name: "Unichain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://mainnet.unichain.org"] } },
});

const xLayer = defineChain({
  id: 196,
  name: "X Layer",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.xlayer.tech"] } },
});

const CHAINS: Record<number, Chain> = {
  1: mainnet,
  8453: base,
  10: optimism,
  42161: arbitrum,
  137: polygon,
  56: bsc,
  143: monad,
  130: unichain,
  196: xLayer,
  100: gnosis,
};

export function getChain(chainId: number): Chain | undefined {
  return CHAINS[chainId];
}

function defaultPublicRpcs(chainId: number): string[] {
  const map: Record<number, string[]> = {
    1: ["https://eth.llamarpc.com"],
    8453: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    10: ["https://mainnet.optimism.io"],
    42161: ["https://arb1.arbitrum.io/rpc"],
    137: ["https://polygon-rpc.com"],
    56: ["https://bsc-dataseed.binance.org"],
    143: ["https://rpc.monad.xyz"],
    130: ["https://mainnet.unichain.org"],
    196: ["https://rpc.xlayer.tech"],
    100: ["https://rpc.gnosischain.com"],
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

export function getRpcUrl(chainId: number, env: Env): string {
  return getRpcUrls(chainId, env)[0]!;
}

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
