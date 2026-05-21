import type { Env } from "./env.js";

export const WC_AUTO_REBALANCE_UNAVAILABLE = "wc_auto_rebalance_unavailable" as const;

export function parseWcAutoRebalanceChainIds(raw: string | undefined): number[] {
  if (!raw || !raw.trim()) return [];
  const out: number[] = [];
  for (const part of raw.split(",")) {
    const t = part.trim();
    if (!t) continue;
    const n = Number(t);
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return [...new Set(out)];
}

export function getWcAutoRebalanceChainIds(env: Env): number[] {
  return parseWcAutoRebalanceChainIds(env.WC_AUTO_REBALANCE_CHAIN_IDS);
}

export function isWcAutoRebalanceEnabledForChain(chainId: number, env: Env): boolean {
  return getWcAutoRebalanceChainIds(env).includes(chainId);
}
