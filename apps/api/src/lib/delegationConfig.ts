import type { Env } from "./env.js";

export function getRebalanceDelegateAddressFromEnv(env: Env, chainId: number): `0x${string}` | null {
  const map: Partial<Record<number, string | undefined>> = {
    8453: env.REBALANCE_DELEGATE_ADDRESS_8453,
  };
  const raw = map[chainId];
  if (!raw || raw === "0x0000000000000000000000000000000000000000") return null;
  return raw as `0x${string}`;
}
