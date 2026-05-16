import { SUPPORTED_CHAIN_IDS, type SupportedChainId } from "@arus/contracts";
import type { FlatCurrencyRow, TaggedBillingRow } from "./currencyOptionsModel.js";

const SUPPORTED = new Set<number>(SUPPORTED_CHAIN_IDS);

/** Pay codes we never treat as ARUS-supported chains (BSC, TRON, etc.). */
function isExcludedPayCode(code: string): boolean {
  const c = code.toLowerCase();
  if (c.includes("trc")) return true;
  if (c.includes("trx") && !c.includes("matrix")) return true;
  if (c.includes("bep") && !c.endsWith("bsc")) return true;
  if (c.includes("sol") || c.includes("spl")) return true;
  if (c === "btc" || c.startsWith("btc") || c.includes("bitcoin")) return true;
  if (!c.includes("polygon") && c.includes("ton")) return true;
  if (c.includes("doge")) return true;
  if (c.includes("ltc") || c.includes("litecoin")) return true;
  return false;
}

function isAmbiguousNetworkLabel(networkRaw: string): boolean {
  const k = networkRaw.trim().toLowerCase().replace(/\s+/g, " ");
  return k === "ethereum / l2" || k === "other";
}

function chainFromNetworkString(networkRaw: string): SupportedChainId | null {
  const s = networkRaw.trim().toLowerCase();
  if (!s) return null;
  if (/\b(bsc|bnb\s*smart|binance\s*smart)\b/.test(s)) return 56;
  if (/\b(tron|trx|trc)\b/.test(s)) return null;
  if (/\b(solana|spl)\b/.test(s)) return null;
  if (/\b(bitcoin|btc)\b/.test(s)) return null;
  if (/\bton\b/.test(s)) return null;
  if (/\b(polygon|matic)\b/.test(s)) return 137;
  if (/\b(arbitrum|arb\s*one)\b/.test(s) || s === "arb") return 42161;
  if (/\b(optimism|op\s*mainnet)\b/.test(s) || s === "op") return 10;
  if (/\bbase\b/.test(s)) return 8453;
  if (/\b(ethereum|eth|erc20|mainnet)\b/.test(s)) return 1;
  return null;
}

const OPTIMISM_STEMS = new Set([
  "usdt",
  "usdc",
  "dai",
  "eth",
  "weth",
  "wbtc",
  "frax",
  "mim",
  "tusd",
  "lusd",
  "busd",
  "gusd",
  "pyusd",
  "eurc",
  "crv",
  "snx",
  "link",
  "aave",
  "op",
]);

const ARBITRUM_STEMS = new Set([
  "usdt",
  "usdc",
  "dai",
  "eth",
  "weth",
  "wbtc",
  "frax",
  "arb",
  "gmx",
  "magic",
  "link",
  "crv",
]);

const BSC_STEMS = new Set([
  "usdt",
  "usdc",
  "busd",
  "dai",
  "eth",
  "weth",
  "wbnb",
  "btcb",
  "btc",
]);

const BASE_STEMS = new Set([
  "usdt",
  "usdc",
  "dai",
  "eth",
  "weth",
  "wbtc",
  "cbeth",
  "frax",
  "aave",
  "crv",
  "link",
  "op",
  "snx",
]);

function stemMatchesKnown(stem: string, roots: Set<string>): boolean {
  for (const r of roots) {
    if (stem === r) return true;
    if (stem.startsWith(r) && stem.length <= r.length + 4) return true;
  }
  return false;
}

/** Map NOWPayments `pay_currency` to a supported chain; default deny. */
function chainFromPayCodeStrict(code: string): SupportedChainId | null {
  const c = code.toLowerCase();
  if (isExcludedPayCode(c)) return null;
  if (c.includes("zksync") || c.includes("linea") || c.includes("scroll") || c.includes("blast")) return null;

  if (c.includes("polygon") || c.includes("matic")) return 137;

  if (c.includes("arbitrum")) return 42161;
  if (c.endsWith("arb")) {
    const stem = c.slice(0, -3);
    if (stem.length < 2) return null;
    return stemMatchesKnown(stem, ARBITRUM_STEMS) ? 42161 : null;
  }

  if (c.includes("optimism") || c.includes("opeth")) return 10;
  if (c === "op") return 10;
  if (c.endsWith("op")) {
    const stem = c.slice(0, -2);
    if (stem.length < 2) return null;
    return stemMatchesKnown(stem, OPTIMISM_STEMS) ? 10 : null;
  }

  if (c.endsWith("bsc")) {
    const stem = c.slice(0, -3);
    if (stem.length < 2) return null;
    return stemMatchesKnown(stem, BSC_STEMS) ? 56 : null;
  }

  if (c.includes("coinbase")) return null;
  if (c === "base") return 8453;
  if (c.endsWith("base")) {
    const stem = c.slice(0, -4);
    if (stem.length < 2) return null;
    return stemMatchesKnown(stem, BASE_STEMS) ? 8453 : null;
  }

  if (c.includes("erc20")) return 1;

  return null;
}

/**
 * Resolve a NOWPayments currency row to a single supported EVM chain id, or null.
 * Ambiguous bucket labels ("Ethereum / L2", "Other") never use the network string alone.
 */
export function resolveSupportedChainId(row: FlatCurrencyRow): SupportedChainId | null {
  const ambiguous = isAmbiguousNetworkLabel(row.network);
  const fromCode = chainFromPayCodeStrict(row.code);

  if (ambiguous) {
    if (fromCode === null || !SUPPORTED.has(fromCode)) return null;
    return fromCode;
  }

  const fromNet = chainFromNetworkString(row.network);

  if (fromCode !== null && fromNet !== null) {
    if (!SUPPORTED.has(fromCode) || !SUPPORTED.has(fromNet)) return null;
    if (fromCode !== fromNet) return null;
    return fromCode;
  }
  if (fromCode !== null) {
    return SUPPORTED.has(fromCode) ? fromCode : null;
  }
  if (fromNet !== null) {
    return SUPPORTED.has(fromNet) ? fromNet : null;
  }
  return null;
}

export function tagBillingRowsWithChainId(rows: FlatCurrencyRow[]): TaggedBillingRow[] {
  const out: TaggedBillingRow[] = [];
  for (const row of rows) {
    const chainId = resolveSupportedChainId(row);
    if (chainId !== null) out.push({ row, chainId });
  }
  return out;
}

export function isBillingRowOnSupportedChain(row: FlatCurrencyRow): boolean {
  return resolveSupportedChainId(row) !== null;
}

export function filterBillingRowsForSupportedChains(rows: FlatCurrencyRow[]): FlatCurrencyRow[] {
  return tagBillingRowsWithChainId(rows).map((t) => t.row);
}
