import { createPublicClient, http, type PublicClient } from "viem";
import type { Env } from "./env.js";

export function getPublicClient(chainId: number, env: Env): PublicClient {
  const key = `RPC_URL_${chainId}` as keyof Env;
  const url = (env[key] as string | undefined) ?? defaultPublicRpc(chainId);
  return createPublicClient({ transport: http(url) });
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
