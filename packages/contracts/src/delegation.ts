/** Deployed ArusRebalanceDelegate per chain (set in API env at runtime). */
export function getRebalanceDelegateAddress(
  chainId: number,
  addresses: Partial<Record<number, string | undefined>>,
): `0x${string}` | null {
  const raw = addresses[chainId];
  if (!raw || raw === "0x0000000000000000000000000000000000000000") return null;
  return raw as `0x${string}`;
}
