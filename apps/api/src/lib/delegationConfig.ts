import { SUPPORTED_CHAIN_IDS } from "@arus/contracts";
import type { Env } from "./env.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const DELEGATE_ENV_PREFIX = "REBALANCE_DELEGATE_ADDRESS_";

/** Read `REBALANCE_DELEGATE_ADDRESS_<chainId>` from process.env for all supported chains. */
export function parseDelegateAddressesFromProcessEnv(): Partial<Record<number, string>> {
  const out: Partial<Record<number, string>> = {};
  for (const chainId of SUPPORTED_CHAIN_IDS) {
    const raw = process.env[`${DELEGATE_ENV_PREFIX}${chainId}`]?.trim();
    if (raw) out[chainId] = raw;
  }
  return out;
}

function normalizeDelegateAddress(raw: string | undefined): `0x${string}` | null {
  if (!raw || raw === ZERO_ADDRESS) return null;
  return raw as `0x${string}`;
}

export function getRebalanceDelegateAddressFromEnv(_env: Env, chainId: number): `0x${string}` | null {
  const fromEnv = process.env[`${DELEGATE_ENV_PREFIX}${chainId}`]?.trim();
  if (fromEnv) return normalizeDelegateAddress(fromEnv);
  if (chainId === 8453 && _env.REBALANCE_DELEGATE_ADDRESS_8453) {
    return normalizeDelegateAddress(_env.REBALANCE_DELEGATE_ADDRESS_8453);
  }
  return null;
}

export function listConfiguredDelegateChainIds(_env: Env): number[] {
  const ids: number[] = [];
  for (const chainId of SUPPORTED_CHAIN_IDS) {
    if (getRebalanceDelegateAddressFromEnv(_env, chainId)) ids.push(chainId);
  }
  return ids;
}
