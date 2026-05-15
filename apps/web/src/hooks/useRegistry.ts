import { useQuery } from "@tanstack/react-query";
import type { TokenSymbol } from "@arus/contracts";
import { apiFetch } from "../lib/api";

export type RegistryNetwork = {
  chainId: number;
  name: string;
  nativeSymbol: string;
  sortOrder: number;
};

export type RegistryToken = {
  symbol: TokenSymbol;
  address: `0x${string}`;
  decimals: number;
  sortOrder: number;
  tier: "core" | "extended";
  uiLabel: string | null;
};

export type RegistryPair = {
  id: string;
  label: string;
  tokenA: TokenSymbol;
  tokenB: TokenSymbol;
  fees: number[];
};

type NetworksResponse = { networks: RegistryNetwork[] };
type TokensResponse = { chainId: number; tokens: RegistryToken[] };
type PairsResponse = { chainId: number; pairs: RegistryPair[] };

const REGISTRY_STALE_MS = 10 * 60 * 1000;

export function useRegistryNetworks() {
  return useQuery({
    queryKey: ["registry", "networks"],
    queryFn: async () => {
      const res = await apiFetch("/registry/networks");
      if (!res.ok) throw new Error("registry_networks_failed");
      const data = (await res.json()) as NetworksResponse;
      return data.networks;
    },
    staleTime: REGISTRY_STALE_MS,
  });
}

export function useRegistryTokens(chainId: number | null) {
  return useQuery({
    queryKey: ["registry", "tokens", chainId],
    enabled: chainId != null,
    queryFn: async () => {
      const res = await apiFetch(`/registry/tokens?chainId=${chainId}`);
      if (!res.ok) throw new Error("registry_tokens_failed");
      const data = (await res.json()) as TokensResponse;
      return data.tokens;
    },
    staleTime: REGISTRY_STALE_MS,
  });
}

export function useRegistryPairs(chainId: number | null) {
  return useQuery({
    queryKey: ["registry", "pairs", chainId],
    enabled: chainId != null,
    queryFn: async () => {
      const res = await apiFetch(`/registry/pairs?chainId=${chainId}`);
      if (!res.ok) throw new Error("registry_pairs_failed");
      const data = (await res.json()) as PairsResponse;
      return data.pairs;
    },
    staleTime: REGISTRY_STALE_MS,
  });
}

export function getTokenBySymbolFromList(
  tokens: RegistryToken[] | undefined,
  symbol: TokenSymbol,
): RegistryToken | null {
  if (!tokens) return null;
  return tokens.find((t) => t.symbol === symbol) ?? null;
}

export function resolveTokenFromMap(
  tokenMapByChain: Record<number, RegistryToken[]> | undefined,
  chainId: number,
  address: string | null,
): { symbol: string | null; decimals: number | null } {
  if (!address || !tokenMapByChain) return { symbol: null, decimals: null };
  const target = address.toLowerCase();
  for (const t of tokenMapByChain[chainId] ?? []) {
    if (t.address.toLowerCase() === target) {
      return { symbol: t.symbol, decimals: t.decimals };
    }
  }
  return { symbol: null, decimals: null };
}

export function useAllRegistryTokens() {
  const networksQuery = useRegistryNetworks();
  return useQuery({
    queryKey: [
      "registry",
      "all-tokens",
      networksQuery.data?.map((n) => n.chainId).join(",") ?? "",
    ],
    enabled: (networksQuery.data?.length ?? 0) > 0,
    queryFn: async () => {
      const networks = networksQuery.data!;
      const map: Record<number, RegistryToken[]> = {};
      await Promise.all(
        networks.map(async (n) => {
          const res = await apiFetch(`/registry/tokens?chainId=${n.chainId}`);
          if (!res.ok) return;
          const data = (await res.json()) as TokensResponse;
          map[n.chainId] = data.tokens;
        }),
      );
      return map;
    },
    staleTime: REGISTRY_STALE_MS,
  });
}
