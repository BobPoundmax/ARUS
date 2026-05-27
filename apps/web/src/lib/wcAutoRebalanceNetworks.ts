import type { RegistryNetwork } from "../hooks/useRegistry";

export function networkNamesForChainIds(
  chainIds: number[],
  networks: RegistryNetwork[] | undefined,
): string {
  if (chainIds.length === 0) return "";
  return chainIds
    .map((id) => networks?.find((n) => n.chainId === id)?.name ?? String(id))
    .join(", ");
}

export function networkNameForChainId(
  chainId: number,
  networks: RegistryNetwork[] | undefined,
): string {
  return networks?.find((n) => n.chainId === chainId)?.name ?? String(chainId);
}
